//! 在 LiteSVM 執行編譯後的 aihub-deposit 程式。
//! 需要先建置程式：`cargo-build-sbf`（在 programs/aihub-deposit 目錄），或從 repo 根目錄 `pnpm program:test`。
use aihub_deposit::{accounts, instruction, Config, DepositError, Deposited, TREASURY_CHANGE_DELAY_SECS};
use anchor_lang::{AccountDeserialize, AnchorDeserialize, Discriminator, InstructionData, ToAccountMetas};
use litesvm::types::{FailedTransactionMetadata, TransactionMetadata};
use litesvm::LiteSVM;
use solana_account::Account;
use solana_address::Address;
use solana_clock::Clock;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_message::Message;
use solana_signer::Signer;
use solana_transaction::Transaction;

const SO: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../aihub-deposit/target/deploy/aihub_deposit.so");
const MIN: u64 = 100_000_000; // 100 USD
const ALICE: [u8; 20] = [0x64, 0xfd, 0xac, 0x51, 0xa7, 0x4b, 0xec, 0x42, 0x7e, 0x30, 0x24, 0xf8, 0xbd, 0x6c, 0xab, 0x20, 0xd3, 0xa3, 0x74, 0x18];
const BOB: [u8; 20] = [0xb0; 20];

const TOKEN_PROGRAM: Address = Address::from_str_const("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ATA_PROGRAM: Address = Address::from_str_const("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const LOADER: Address = Address::from_str_const("BPFLoaderUpgradeab1e11111111111111111111111");
const SYSTEM: Address = Address::from_str_const("11111111111111111111111111111111");

fn program_id() -> Address {
    Address::new_from_array(aihub_deposit::ID.to_bytes())
}
/// Anchor 的 Pubkey 與測試工具的 Address 可能是不同版本的型別，統一經由 bytes 轉換
fn pk(a: &Address) -> anchor_lang::prelude::Pubkey {
    anchor_lang::prelude::Pubkey::new_from_array(a.to_bytes())
}
fn pda(seeds: &[&[u8]], program: &Address) -> Address {
    Address::find_program_address(seeds, program).0
}
fn config_address() -> Address {
    pda(&[b"config"], &program_id())
}
fn vault_address(id: &[u8; 20]) -> Address {
    pda(&[b"vault", id], &program_id())
}
fn token_account(owner: &Address, mint: &Address) -> Address {
    pda(&[owner.as_ref(), TOKEN_PROGRAM.as_ref(), mint.as_ref()], &ATA_PROGRAM)
}

/// 把 Anchor 產生的帳戶清單與指令資料組成指令
fn ix(accounts: impl ToAccountMetas, data: impl InstructionData) -> Instruction {
    Instruction {
        program_id: program_id(),
        accounts: accounts
            .to_account_metas(None)
            .into_iter()
            .map(|m| AccountMeta { pubkey: Address::new_from_array(m.pubkey.to_bytes()), is_signer: m.is_signer, is_writable: m.is_writable })
            .collect(),
        data: data.data(),
    }
}

struct Chain {
    svm: LiteSVM,
    payer: Keypair,
    authority: Keypair,
    treasury: Address,
    usdt: Address,
    usdc: Address,
}

impl Chain {
    /// 載入程式（升級權限為 authority）、建立兩個 6 位小數的 mint；`initialized` 為真時一併初始化設定
    fn new(initialized: bool) -> Self {
        let mut svm = LiteSVM::new();
        let payer = Keypair::new();
        let authority = Keypair::new();
        svm.airdrop(&payer.pubkey(), 100_000_000_000).unwrap();
        svm.airdrop(&authority.pubkey(), 10_000_000_000).unwrap();

        // 以「可升級程式」的形式載入：initialize 會檢查 ProgramData 帳戶裡的升級權限
        let elf = std::fs::read(SO).expect("program not built: run cargo-build-sbf in programs/aihub-deposit");
        let program_data = pda(&[program_id().as_ref()], &LOADER);
        let mut pd = Vec::with_capacity(45 + elf.len());
        pd.extend_from_slice(&3u32.to_le_bytes()); // UpgradeableLoaderState::ProgramData
        pd.extend_from_slice(&0u64.to_le_bytes()); // 部署時的 slot
        pd.push(1); // Some(upgrade authority)
        pd.extend_from_slice(authority.pubkey().as_ref());
        pd.extend_from_slice(&elf);
        let mut prog = Vec::with_capacity(36);
        prog.extend_from_slice(&2u32.to_le_bytes()); // UpgradeableLoaderState::Program
        prog.extend_from_slice(program_data.as_ref());
        let rent = |svm: &LiteSVM, n: usize| svm.minimum_balance_for_rent_exemption(n);
        let pd_lamports = rent(&svm, pd.len());
        svm.set_account(program_data, Account { lamports: pd_lamports, data: pd, owner: LOADER, executable: false, rent_epoch: 0 }).unwrap();
        let prog_lamports = rent(&svm, prog.len());
        svm.set_account(program_id(), Account { lamports: prog_lamports, data: prog, owner: LOADER, executable: true, rent_epoch: 0 }).unwrap();

        let mut chain = Chain { svm, payer, authority, treasury: Keypair::new().pubkey(), usdt: Address::default(), usdc: Address::default() };
        chain.usdt = chain.create_mint(6);
        chain.usdc = chain.create_mint(6);
        if initialized {
            let init = chain.initialize_ix(&chain.authority.pubkey(), chain.treasury, chain.usdt, chain.usdc, MIN);
            chain.ok(&[init], &[&chain.authority.insecure_clone()]);
            let (t, usdt, usdc) = (chain.treasury, chain.usdt, chain.usdc);
            chain.fund(&t, &usdt, 0);
            chain.fund(&t, &usdc, 0);
        }
        chain
    }

    /// 直接寫入一個 SPL Token 的 mint 帳戶
    fn create_mint(&mut self, decimals: u8) -> Address {
        let mint = Keypair::new().pubkey();
        let mut data = vec![0u8; 82];
        data[0..4].copy_from_slice(&1u32.to_le_bytes()); // mint_authority: Some
        data[4..36].copy_from_slice(self.payer.pubkey().as_ref());
        data[44] = decimals;
        data[45] = 1; // is_initialized
        let lamports = self.svm.minimum_balance_for_rent_exemption(82);
        self.svm.set_account(mint, Account { lamports, data, owner: TOKEN_PROGRAM, executable: false, rent_epoch: 0 }).unwrap();
        mint
    }

    /// 讓 owner 對 mint 的代幣帳戶多出 amount（帳戶不存在時建立）；回傳代幣帳戶位址。
    /// 用來模擬使用者把代幣轉進金庫。
    fn fund(&mut self, owner: &Address, mint: &Address, amount: u64) -> Address {
        let ata = token_account(owner, mint);
        let current = self.svm.get_account(&ata).map(|a| u64::from_le_bytes(a.data[64..72].try_into().unwrap())).unwrap_or(0);
        let mut data = vec![0u8; 165];
        data[0..32].copy_from_slice(mint.as_ref());
        data[32..64].copy_from_slice(owner.as_ref());
        data[64..72].copy_from_slice(&(current + amount).to_le_bytes());
        data[108] = 1; // AccountState::Initialized
        let lamports = self.svm.minimum_balance_for_rent_exemption(165);
        self.svm.set_account(ata, Account { lamports, data, owner: TOKEN_PROGRAM, executable: false, rent_epoch: 0 }).unwrap();
        ata
    }

    fn deposit(&mut self, id: &[u8; 20], mint: &Address, amount: u64) -> Address {
        let vault = vault_address(id);
        self.fund(&vault, mint, amount)
    }

    fn balance(&self, token: &Address) -> u64 {
        u64::from_le_bytes(self.svm.get_account(token).expect("token account").data[64..72].try_into().unwrap())
    }

    fn config(&self) -> Config {
        let acc = self.svm.get_account(&config_address()).expect("config account");
        Config::try_deserialize(&mut acc.data.as_slice()).unwrap()
    }

    fn send(&mut self, ixs: &[Instruction], extra_signers: &[&Keypair]) -> Result<TransactionMetadata, FailedTransactionMetadata> {
        let payer = self.payer.insecure_clone();
        let mut signers: Vec<&Keypair> = vec![&payer];
        signers.extend_from_slice(extra_signers);
        let msg = Message::new(ixs, Some(&payer.pubkey()));
        let tx = Transaction::new(&signers, msg, self.svm.latest_blockhash());
        let res = self.svm.send_transaction(tx);
        self.svm.expire_blockhash(); // 讓內容相同的交易可以再送一次
        res
    }

    fn ok(&mut self, ixs: &[Instruction], extra_signers: &[&Keypair]) -> TransactionMetadata {
        match self.send(ixs, extra_signers) {
            Ok(meta) => meta,
            Err(e) => panic!("transaction failed: {:?}\n{}", e.err, e.meta.logs.join("\n")),
        }
    }

    /// 預期失敗，且錯誤是程式的這個自訂錯誤
    fn fails_with(&mut self, ixs: &[Instruction], extra_signers: &[&Keypair], expected: DepositError) {
        let code = 6000 + expected as u32;
        match self.send(ixs, extra_signers) {
            Ok(_) => panic!("expected failure with {expected:?}, but the transaction succeeded"),
            Err(e) => {
                let text = format!("{:?}", e.err);
                assert!(text.contains(&format!("Custom({code})")), "expected {expected:?} ({code}), got {text}\n{}", e.meta.logs.join("\n"));
            }
        }
    }

    /// 預期失敗（不指定原因；用於被 Anchor 的帳戶檢查擋下的情況）
    fn fails(&mut self, ixs: &[Instruction], extra_signers: &[&Keypair]) {
        assert!(self.send(ixs, extra_signers).is_err(), "expected the transaction to fail");
    }

    fn advance(&mut self, seconds: i64) {
        let mut clock: Clock = self.svm.get_sysvar();
        clock.unix_timestamp += seconds;
        self.svm.set_sysvar(&clock);
    }

    fn initialize_ix(&self, authority: &Address, treasury: Address, usdt: Address, usdc: Address, min: u64) -> Instruction {
        ix(
            accounts::Initialize {
                config: pk(&config_address()),
                authority: pk(authority),
                program: pk(&program_id()),
                program_data: pk(&pda(&[program_id().as_ref()], &LOADER)),
                usdt_mint: pk(&usdt),
                usdc_mint: pk(&usdc),
                system_program: pk(&SYSTEM),
            },
            instruction::Initialize { treasury: pk(&treasury), min_sweep_amount: min },
        )
    }

    fn sweep_accounts(&self, id: &[u8; 20], mint: &Address, treasury: &Address) -> accounts::Sweep {
        let vault = vault_address(id);
        accounts::Sweep {
            config: pk(&config_address()),
            vault: pk(&vault),
            mint: pk(mint),
            vault_token: pk(&token_account(&vault, mint)),
            treasury_token: pk(&token_account(treasury, mint)),
            token_program: pk(&TOKEN_PROGRAM),
            event_authority: pk(&pda(&[b"__event_authority"], &program_id())),
            program: pk(&program_id()),
        }
    }

    fn sweep_ix(&self, id: &[u8; 20], mint: &Address) -> Instruction {
        ix(self.sweep_accounts(id, mint, &self.treasury), instruction::Sweep { account_id: *id })
    }

    fn admin(&self, who: &Address) -> accounts::AdminOnly {
        accounts::AdminOnly { config: pk(&config_address()), admin: pk(who) }
    }
}

/// 從交易的內部指令找出本程式以自我 CPI 發出的 Deposited 事件
fn deposited_events(meta: &TransactionMetadata) -> Vec<Deposited> {
    const EVENT_IX_TAG: [u8; 8] = [0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d];
    meta.inner_instructions
        .iter()
        .flatten()
        .filter_map(|inner| {
            let data = &inner.instruction.data;
            if data.len() < 16 || data[..8] != EVENT_IX_TAG || data[8..16] != *Deposited::DISCRIMINATOR {
                return None;
            }
            Deposited::try_from_slice(&data[16..]).ok()
        })
        .collect()
}

// ───────────────────────── initialize ─────────────────────────

#[test]
fn only_the_upgrade_authority_can_initialize_and_only_once() {
    let mut c = Chain::new(false);
    let stranger = c.payer.insecure_clone();
    let by_stranger = c.initialize_ix(&stranger.pubkey(), stranger.pubkey(), c.usdt, c.usdc, 0);
    c.fails_with(&[by_stranger], &[], DepositError::NotUpgradeAuthority);

    let authority = c.authority.insecure_clone();
    let init = c.initialize_ix(&authority.pubkey(), c.treasury, c.usdt, c.usdc, MIN);
    c.ok(&[init.clone()], &[&authority]);
    let cfg = c.config();
    assert_eq!(cfg.admin, pk(&authority.pubkey()));
    assert_eq!(cfg.treasury, pk(&c.treasury));
    assert_eq!((cfg.usdt_mint, cfg.usdc_mint), (pk(&c.usdt), pk(&c.usdc)));
    assert_eq!(cfg.min_sweep_amount, MIN);
    assert!(!cfg.paused);
    assert_eq!(cfg.pending_admin, Default::default());
    assert_eq!(cfg.treasury_change_at, 0);

    c.fails(&[init], &[&authority]); // 設定帳戶已存在
}

#[test]
fn initialize_rejects_non_six_decimal_and_duplicate_mints() {
    let mut c = Chain::new(false);
    let authority = c.authority.insecure_clone();
    let nine = c.create_mint(9);
    let bad_decimals = c.initialize_ix(&authority.pubkey(), c.treasury, c.usdt, nine, MIN);
    c.fails_with(&[bad_decimals], &[&authority], DepositError::UnsupportedDecimals);
    let duplicate = c.initialize_ix(&authority.pubkey(), c.treasury, c.usdt, c.usdt, MIN);
    c.fails_with(&[duplicate], &[&authority], DepositError::DuplicateMint);
    let no_treasury = c.initialize_ix(&authority.pubkey(), Address::default(), c.usdt, c.usdc, MIN);
    c.fails_with(&[no_treasury], &[&authority], DepositError::InvalidTreasury);
}

// ───────────────────────── sweep ─────────────────────────

#[test]
fn sweep_moves_the_full_balance_to_the_treasury_and_emits_deposited() {
    let mut c = Chain::new(true);
    let usdc = c.usdc;
    let vault_token = c.deposit(&ALICE, &usdc, 150_000_000);
    let sweep = c.sweep_ix(&ALICE, &usdc);
    let meta = c.ok(&[sweep], &[]);

    assert_eq!(c.balance(&vault_token), 0);
    assert_eq!(c.balance(&token_account(&c.treasury, &usdc)), 150_000_000);
    let events = deposited_events(&meta);
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].account_id, ALICE);
    assert_eq!(events[0].mint, pk(&usdc));
    assert_eq!(events[0].amount, 150_000_000);
}

#[test]
fn anyone_can_sweep_and_each_token_has_its_own_threshold() {
    let mut c = Chain::new(true);
    let (usdt, usdc) = (c.usdt, c.usdc);
    // payer 不是管理者，也不是升級權限持有者
    c.deposit(&ALICE, &usdt, 100_000_000);
    c.deposit(&ALICE, &usdc, 99_999_999);
    let sweep_usdt = c.sweep_ix(&ALICE, &usdt);
    c.ok(&[sweep_usdt], &[]);
    assert_eq!(c.balance(&token_account(&c.treasury, &usdt)), 100_000_000);
    let sweep_usdc = c.sweep_ix(&ALICE, &usdc);
    c.fails_with(&[sweep_usdc], &[], DepositError::BelowMinimum);
}

#[test]
fn below_minimum_stays_in_the_vault_until_topped_up() {
    let mut c = Chain::new(true);
    let usdc = c.usdc;
    let vault_token = c.deposit(&BOB, &usdc, 60_000_000);
    let sweep = c.sweep_ix(&BOB, &usdc);
    c.fails_with(&[sweep.clone()], &[], DepositError::BelowMinimum);
    assert_eq!(c.balance(&vault_token), 60_000_000);

    c.deposit(&BOB, &usdc, 40_000_000);
    c.ok(&[sweep], &[]);
    assert_eq!(c.balance(&token_account(&c.treasury, &usdc)), 100_000_000);
}

#[test]
fn an_empty_vault_cannot_be_swept_even_with_zero_threshold() {
    let mut c = Chain::new(true);
    let (usdc, authority) = (c.usdc, c.authority.insecure_clone());
    c.deposit(&ALICE, &usdc, 0);
    let set_min = ix(c.admin(&authority.pubkey()), instruction::SetMinSweepAmount { min_sweep_amount: 0 });
    c.ok(&[set_min], &[&authority]);
    let sweep = c.sweep_ix(&ALICE, &usdc);
    c.fails_with(&[sweep], &[], DepositError::BelowMinimum);
}

#[test]
fn the_destination_must_be_the_treasury_token_account() {
    let mut c = Chain::new(true);
    let usdc = c.usdc;
    let attacker = Keypair::new().pubkey();
    let attacker_token = c.fund(&attacker, &usdc, 0);
    let vault_token = c.deposit(&ALICE, &usdc, 200_000_000);

    let mut accounts = c.sweep_accounts(&ALICE, &usdc, &c.treasury);
    accounts.treasury_token = pk(&attacker_token);
    c.fails(&[ix(accounts, instruction::Sweep { account_id: ALICE })], &[]);
    assert_eq!(c.balance(&vault_token), 200_000_000);
    assert_eq!(c.balance(&attacker_token), 0);
}

#[test]
fn a_vault_cannot_be_swept_under_another_account_id() {
    let mut c = Chain::new(true);
    let usdc = c.usdc;
    let alice_token = c.deposit(&ALICE, &usdc, 200_000_000);
    // 帳號代碼寫 BOB（事件會記到 BOB），但代幣帳戶換成 ALICE 的
    let mut accounts = c.sweep_accounts(&BOB, &usdc, &c.treasury);
    accounts.vault_token = pk(&alice_token);
    c.fails(&[ix(accounts, instruction::Sweep { account_id: BOB })], &[]);
    assert_eq!(c.balance(&alice_token), 200_000_000);
}

#[test]
fn only_configured_mints_are_accepted() {
    let mut c = Chain::new(true);
    let other = c.create_mint(6);
    let treasury = c.treasury;
    c.fund(&treasury, &other, 0);
    c.deposit(&ALICE, &other, 500_000_000);
    let sweep = c.sweep_ix(&ALICE, &other);
    c.fails_with(&[sweep], &[], DepositError::UnsupportedMint);
}

#[test]
fn events_cannot_be_forged_by_calling_the_program_directly() {
    let mut c = Chain::new(true);
    let mut data = vec![0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d];
    data.extend_from_slice(Deposited::DISCRIMINATOR);
    data.extend_from_slice(&ALICE);
    data.extend_from_slice(c.usdc.as_ref());
    data.extend_from_slice(&1_000_000_000_000u64.to_le_bytes());
    // 事件指令要求 event_authority 簽署，只有程式自己（透過 CPI）簽得出來
    let event_authority = pda(&[b"__event_authority"], &program_id());
    let fake = Instruction { program_id: program_id(), accounts: vec![AccountMeta::new_readonly(event_authority, false)], data };
    c.fails(&[fake], &[]);
}

// ───────────────────────── 管理 ─────────────────────────

#[test]
fn pausing_blocks_sweeps_and_only_the_admin_can_change_settings() {
    let mut c = Chain::new(true);
    let (usdc, authority, stranger) = (c.usdc, c.authority.insecure_clone(), c.payer.insecure_clone());
    c.deposit(&ALICE, &usdc, 100_000_000);

    let by_stranger = ix(c.admin(&stranger.pubkey()), instruction::SetPaused { paused: true });
    c.fails_with(&[by_stranger], &[], DepositError::NotAdmin);
    let min_by_stranger = ix(c.admin(&stranger.pubkey()), instruction::SetMinSweepAmount { min_sweep_amount: 1 });
    c.fails_with(&[min_by_stranger], &[], DepositError::NotAdmin);

    let pause = ix(c.admin(&authority.pubkey()), instruction::SetPaused { paused: true });
    c.ok(&[pause], &[&authority]);
    let sweep = c.sweep_ix(&ALICE, &usdc);
    c.fails_with(&[sweep.clone()], &[], DepositError::Paused);

    let unpause = ix(c.admin(&authority.pubkey()), instruction::SetPaused { paused: false });
    c.ok(&[unpause], &[&authority]);
    c.ok(&[sweep], &[]);
}

#[test]
fn admin_transfer_takes_effect_only_after_the_nominee_accepts() {
    let mut c = Chain::new(true);
    let authority = c.authority.insecure_clone();
    let (next, stranger) = (Keypair::new(), Keypair::new());
    let propose = ix(c.admin(&authority.pubkey()), instruction::ProposeAdmin { new_admin: pk(&next.pubkey()) });
    c.ok(&[propose], &[&authority]);
    assert_eq!(c.config().admin, pk(&authority.pubkey()));

    let accept = |who: &Keypair| ix(accounts::AcceptAdmin { config: pk(&config_address()), new_admin: pk(&who.pubkey()) }, instruction::AcceptAdmin {});
    c.fails_with(&[accept(&stranger)], &[&stranger], DepositError::NotPendingAdmin);
    c.ok(&[accept(&next)], &[&next]);
    let cfg = c.config();
    assert_eq!(cfg.admin, pk(&next.pubkey()));
    assert_eq!(cfg.pending_admin, Default::default());

    let old_admin = ix(c.admin(&authority.pubkey()), instruction::SetPaused { paused: true });
    c.fails_with(&[old_admin], &[&authority], DepositError::NotAdmin);
}

#[test]
fn treasury_change_waits_48_hours_then_sweeps_go_to_the_new_wallet() {
    let mut c = Chain::new(true);
    let (usdc, authority, old_treasury) = (c.usdc, c.authority.insecure_clone(), c.treasury);
    let next = Keypair::new().pubkey();
    c.fund(&next, &usdc, 0);
    let apply = ix(c.admin(&authority.pubkey()), instruction::ApplyTreasury {});
    c.fails_with(&[apply.clone()], &[&authority], DepositError::NoPendingChange);

    let propose = ix(c.admin(&authority.pubkey()), instruction::ProposeTreasury { new_treasury: pk(&next) });
    c.ok(&[propose], &[&authority]);
    c.fails_with(&[apply.clone()], &[&authority], DepositError::TimelockNotElapsed);
    c.advance(TREASURY_CHANGE_DELAY_SECS - 60);
    c.fails_with(&[apply.clone()], &[&authority], DepositError::TimelockNotElapsed);
    assert_eq!(c.config().treasury, pk(&old_treasury));

    c.advance(120);
    c.ok(&[apply], &[&authority]);
    let cfg = c.config();
    assert_eq!(cfg.treasury, pk(&next));
    assert_eq!(cfg.pending_treasury, Default::default());
    assert_eq!(cfg.treasury_change_at, 0);

    c.deposit(&ALICE, &usdc, 100_000_000);
    // 舊金庫錢包的帳戶不再被接受
    let to_old = ix(c.sweep_accounts(&ALICE, &usdc, &old_treasury), instruction::Sweep { account_id: ALICE });
    c.fails(&[to_old], &[]);
    let to_new = ix(c.sweep_accounts(&ALICE, &usdc, &next), instruction::Sweep { account_id: ALICE });
    c.ok(&[to_new], &[]);
    assert_eq!(c.balance(&token_account(&next, &usdc)), 100_000_000);
    assert_eq!(c.balance(&token_account(&old_treasury, &usdc)), 0);
}

#[test]
fn a_pending_treasury_change_can_be_cancelled() {
    let mut c = Chain::new(true);
    let authority = c.authority.insecure_clone();
    let propose = |c: &Chain, t: Address| ix(c.admin(&authority.pubkey()), instruction::ProposeTreasury { new_treasury: pk(&t) });
    c.ok(&[propose(&c, Keypair::new().pubkey())], &[&authority]);
    c.ok(&[propose(&c, Address::default())], &[&authority]);
    c.advance(TREASURY_CHANGE_DELAY_SECS + 3600);
    let apply = ix(c.admin(&authority.pubkey()), instruction::ApplyTreasury {});
    c.fails_with(&[apply], &[&authority], DepositError::NoPendingChange);
}

#[test]
fn the_admin_can_close_an_empty_vault_token_account_and_recover_rent() {
    let mut c = Chain::new(true);
    let (usdc, authority, stranger) = (c.usdc, c.authority.insecure_clone(), c.payer.insecure_clone());
    let vault_token = c.deposit(&ALICE, &usdc, 100_000_000);
    let recipient = Keypair::new().pubkey();
    let close = |admin: &Address| {
        ix(
            accounts::CloseVaultToken {
                config: pk(&config_address()),
                admin: pk(admin),
                vault: pk(&vault_address(&ALICE)),
                vault_token: pk(&vault_token),
                rent_recipient: pk(&recipient),
                token_program: pk(&TOKEN_PROGRAM),
            },
            instruction::CloseVaultToken { account_id: ALICE },
        )
    };
    c.fails_with(&[close(&authority.pubkey())], &[&authority], DepositError::VaultNotEmpty);
    let sweep = c.sweep_ix(&ALICE, &usdc);
    c.ok(&[sweep], &[]);
    c.fails_with(&[close(&stranger.pubkey())], &[], DepositError::NotAdmin);

    c.ok(&[close(&authority.pubkey())], &[&authority]);
    assert!(c.svm.get_account(&vault_token).map_or(true, |a| a.lamports == 0));
    // 收回的金額等於代幣帳戶（165 bytes）的免租金額
    assert_eq!(c.svm.get_balance(&recipient), Some(c.svm.minimum_balance_for_rent_exemption(165)));
}
