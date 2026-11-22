//! AIHub 入金程式
//!
//! 每位使用者有一個由 CAFECA 身分地址（20 bytes）衍生的金庫 PDA，USDT／USDC 轉入金庫的
//! 關聯代幣帳戶（ATA）。任何人都可以呼叫 `sweep` 把金庫餘額歸集到 Config 指定的金庫錢包；
//! 目的地寫死在鏈上設定裡，所以歸集不需要權限控管。AIHub 後端依 `Deposited` 事件入帳。
//!
//! 金庫 PDA 沒有私鑰，也不需要建立資料帳戶；它只作為代幣帳戶的擁有者。
use anchor_lang::prelude::*;
use anchor_spl::token::{self, CloseAccount, Mint, Token, TokenAccount, TransferChecked};

// 開發用的臨時程式 ID；正式部署前換成由部署者保管的金鑰所對應的位址
declare_id!("5ZespQccYY2WqxRkdC53YW4JL8KXVomeS9yGGFWjeMAw");

/// 記帳單位是 micro-USD，所以只接受 6 位小數的代幣（鏈上最小單位 1:1 對應）
pub const TOKEN_DECIMALS: u8 = 6;
/// 變更金庫錢包的等待時間：提出後至少 48 小時才能生效，讓監控有時間反應
pub const TREASURY_CHANGE_DELAY_SECS: i64 = 48 * 60 * 60;

pub const CONFIG_SEED: &[u8] = b"config";
pub const VAULT_SEED: &[u8] = b"vault";

#[program]
pub mod aihub_deposit {
    use super::*;

    /// 建立設定。只有程式的升級權限持有者可以呼叫，避免部署後被別人搶先初始化。
    /// 兩個代幣的 mint 之後不可更改。
    pub fn initialize(ctx: Context<Initialize>, treasury: Pubkey, min_sweep_amount: u64) -> Result<()> {
        require_keys_neq!(ctx.accounts.usdt_mint.key(), ctx.accounts.usdc_mint.key(), DepositError::DuplicateMint);
        require!(ctx.accounts.usdt_mint.decimals == TOKEN_DECIMALS && ctx.accounts.usdc_mint.decimals == TOKEN_DECIMALS, DepositError::UnsupportedDecimals);
        require_keys_neq!(treasury, Pubkey::default(), DepositError::InvalidTreasury);

        let config = &mut ctx.accounts.config;
        config.admin = ctx.accounts.authority.key();
        config.pending_admin = Pubkey::default();
        config.treasury = treasury;
        config.pending_treasury = Pubkey::default();
        config.treasury_change_at = 0;
        config.usdt_mint = ctx.accounts.usdt_mint.key();
        config.usdc_mint = ctx.accounts.usdc_mint.key();
        config.min_sweep_amount = min_sweep_amount;
        config.paused = false;
        config.bump = ctx.bumps.config;
        Ok(())
    }

    /// 把某位使用者金庫中某個代幣的全部餘額歸集到金庫錢包，並發出 `Deposited` 事件。
    /// 任何人都可以呼叫（付交易費）；餘額低於門檻時拒絕，資金留在金庫等待累積。
    pub fn sweep(ctx: Context<Sweep>, account_id: [u8; 20]) -> Result<()> {
        let config = &ctx.accounts.config;
        require!(!config.paused, DepositError::Paused);

        let amount = ctx.accounts.vault_token.amount;
        require!(amount > 0 && amount >= config.min_sweep_amount, DepositError::BelowMinimum);

        let bump = [ctx.bumps.vault];
        let seeds: &[&[u8]] = &[VAULT_SEED, account_id.as_ref(), &bump];
        token::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.vault_token.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.treasury_token.to_account_info(),
                    authority: ctx.accounts.vault.to_account_info(),
                },
                &[seeds],
            ),
            amount,
            ctx.accounts.mint.decimals,
        )?;

        // 以自我 CPI 發出事件：事件內容記在交易的內部指令裡，不會像日誌那樣被截斷，
        // 而且只有本程式能簽出 event_authority，後端可以確認事件確實由本程式發出
        emit_cpi!(Deposited { account_id, mint: ctx.accounts.mint.key(), amount });
        Ok(())
    }

    /// 關閉餘額為零的金庫代幣帳戶，把租金退給指定帳戶。僅管理者。
    pub fn close_vault_token(ctx: Context<CloseVaultToken>, account_id: [u8; 20]) -> Result<()> {
        require!(ctx.accounts.vault_token.amount == 0, DepositError::VaultNotEmpty);
        let bump = [ctx.bumps.vault];
        let seeds: &[&[u8]] = &[VAULT_SEED, account_id.as_ref(), &bump];
        token::close_account(CpiContext::new_with_signer(
            ctx.accounts.token_program.key(),
            CloseAccount {
                account: ctx.accounts.vault_token.to_account_info(),
                destination: ctx.accounts.rent_recipient.to_account_info(),
                authority: ctx.accounts.vault.to_account_info(),
            },
            &[seeds],
        ))
    }

    pub fn set_paused(ctx: Context<AdminOnly>, paused: bool) -> Result<()> {
        ctx.accounts.config.paused = paused;
        Ok(())
    }

    pub fn set_min_sweep_amount(ctx: Context<AdminOnly>, min_sweep_amount: u64) -> Result<()> {
        ctx.accounts.config.min_sweep_amount = min_sweep_amount;
        Ok(())
    }

    /// 提出變更金庫錢包；`TREASURY_CHANGE_DELAY_SECS` 之後才能以 `apply_treasury` 生效。
    /// 傳入預設位址（全零）可取消尚未生效的變更。
    pub fn propose_treasury(ctx: Context<AdminOnly>, new_treasury: Pubkey) -> Result<()> {
        let config = &mut ctx.accounts.config;
        config.pending_treasury = new_treasury;
        config.treasury_change_at = if new_treasury == Pubkey::default() { 0 } else { Clock::get()?.unix_timestamp + TREASURY_CHANGE_DELAY_SECS };
        emit!(TreasuryChangeProposed { new_treasury, effective_at: config.treasury_change_at });
        Ok(())
    }

    pub fn apply_treasury(ctx: Context<AdminOnly>) -> Result<()> {
        let config = &mut ctx.accounts.config;
        require_keys_neq!(config.pending_treasury, Pubkey::default(), DepositError::NoPendingChange);
        require!(Clock::get()?.unix_timestamp >= config.treasury_change_at, DepositError::TimelockNotElapsed);
        config.treasury = config.pending_treasury;
        config.pending_treasury = Pubkey::default();
        config.treasury_change_at = 0;
        Ok(())
    }

    /// 兩段式移交管理權：現任管理者提名，被提名者自己簽名接受，避免移交到打錯的位址。
    pub fn propose_admin(ctx: Context<AdminOnly>, new_admin: Pubkey) -> Result<()> {
        ctx.accounts.config.pending_admin = new_admin;
        Ok(())
    }

    pub fn accept_admin(ctx: Context<AcceptAdmin>) -> Result<()> {
        let config = &mut ctx.accounts.config;
        config.admin = config.pending_admin;
        config.pending_admin = Pubkey::default();
        Ok(())
    }
}

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    pub pending_admin: Pubkey,
    /// 金庫錢包；歸集的目的地是它對各 mint 的 ATA
    pub treasury: Pubkey,
    pub pending_treasury: Pubkey,
    /// `pending_treasury` 可以生效的時間（Unix 秒）；沒有待生效的變更時為 0
    pub treasury_change_at: i64,
    pub usdt_mint: Pubkey,
    pub usdc_mint: Pubkey,
    /// 單一代幣的最低歸集金額（最小單位）；低於它的餘額留在金庫
    pub min_sweep_amount: u64,
    pub paused: bool,
    pub bump: u8,
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(init, payer = authority, space = 8 + Config::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Account<'info, Config>,
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(constraint = program.programdata_address()? == Some(program_data.key()) @ DepositError::NotUpgradeAuthority)]
    pub program: Program<'info, crate::program::AihubDeposit>,
    #[account(constraint = program_data.upgrade_authority_address == Some(authority.key()) @ DepositError::NotUpgradeAuthority)]
    pub program_data: Account<'info, ProgramData>,
    pub usdt_mint: Account<'info, Mint>,
    pub usdc_mint: Account<'info, Mint>,
    pub system_program: Program<'info, System>,
}

#[event_cpi]
#[derive(Accounts)]
#[instruction(account_id: [u8; 20])]
pub struct Sweep<'info> {
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    /// CHECK: 金庫 PDA，只作為代幣帳戶的擁有者與簽署者；由 seeds 驗證，沒有資料
    #[account(seeds = [VAULT_SEED, account_id.as_ref()], bump)]
    pub vault: UncheckedAccount<'info>,
    #[account(constraint = (mint.key() == config.usdt_mint || mint.key() == config.usdc_mint) @ DepositError::UnsupportedMint)]
    pub mint: Account<'info, Mint>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = vault)]
    pub vault_token: Account<'info, TokenAccount>,
    /// 目的地必須是設定中金庫錢包的 ATA
    #[account(mut, associated_token::mint = mint, associated_token::authority = config.treasury)]
    pub treasury_token: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
#[instruction(account_id: [u8; 20])]
pub struct CloseVaultToken<'info> {
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ DepositError::NotAdmin)]
    pub config: Account<'info, Config>,
    pub admin: Signer<'info>,
    /// CHECK: 金庫 PDA，由 seeds 驗證
    #[account(seeds = [VAULT_SEED, account_id.as_ref()], bump)]
    pub vault: UncheckedAccount<'info>,
    #[account(mut, token::authority = vault)]
    pub vault_token: Account<'info, TokenAccount>,
    /// CHECK: 收回租金的帳戶，由管理者指定
    #[account(mut)]
    pub rent_recipient: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct AdminOnly<'info> {
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ DepositError::NotAdmin)]
    pub config: Account<'info, Config>,
    pub admin: Signer<'info>,
}

#[derive(Accounts)]
pub struct AcceptAdmin<'info> {
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, constraint = config.pending_admin == new_admin.key() @ DepositError::NotPendingAdmin)]
    pub config: Account<'info, Config>,
    pub new_admin: Signer<'info>,
}

/// 一次歸集。AIHub 後端以（交易簽章, 事件所在的內部指令位置）為唯一鍵入帳。
#[event]
pub struct Deposited {
    /// CAFECA 身分合約地址（20 bytes）
    pub account_id: [u8; 20],
    pub mint: Pubkey,
    pub amount: u64,
}

#[event]
pub struct TreasuryChangeProposed {
    pub new_treasury: Pubkey,
    pub effective_at: i64,
}

#[error_code]
pub enum DepositError {
    #[msg("Only the program upgrade authority can initialize")]
    NotUpgradeAuthority,
    #[msg("Only the admin can do this")]
    NotAdmin,
    #[msg("Signer is not the pending admin")]
    NotPendingAdmin,
    #[msg("USDT and USDC mints must be different")]
    DuplicateMint,
    #[msg("Only 6-decimal tokens are supported")]
    UnsupportedDecimals,
    #[msg("Treasury must not be the default address")]
    InvalidTreasury,
    #[msg("This mint is not accepted")]
    UnsupportedMint,
    #[msg("Sweeping is paused")]
    Paused,
    #[msg("Vault balance is below the minimum sweep amount")]
    BelowMinimum,
    #[msg("Vault token account is not empty")]
    VaultNotEmpty,
    #[msg("There is no pending treasury change")]
    NoPendingChange,
    #[msg("The treasury change timelock has not elapsed")]
    TimelockNotElapsed,
}
