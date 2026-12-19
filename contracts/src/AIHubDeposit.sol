// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @title Info: (20261219 - Luphia) AIHub 入金合約
/// @notice Info: (20261219 - Luphia) 以 BorgChain 的原生幣 BOLT 儲值 AIHub 額度（docs/PLAN.md 第 7 節）。
///
/// Info: (20261219 - Luphia) - 付款者呼叫 `deposit(account, minUsdMicro)` 並附上 BOLT。合約依牌價折算成 micro-USD
/// Info: (20261219 - Luphia)   （1 USD = 1,000,000），在同一筆交易把 BOLT 轉給金庫，並發出 `Deposited`。AIHub 的後端
/// Info: (20261219 - Luphia)   只依這個事件入帳。
/// Info: (20261219 - Luphia) - 合約不持有資金、不可升級，沒有 `receive`：不帶資料的直接轉帳會被拒絕。
/// Info: (20261219 - Luphia) - 牌價 `usdMicroPerBolt` 是「1 BOLT 折合多少 micro-USD」，附有效期限，過期後入金一律失敗。
/// Info: (20261219 - Luphia)   牌價管理者一次只能調整 ±20%，而且兩次調整至少相隔一天；管理者不受這兩項限制。
/// Info: (20261219 - Luphia) - 金庫位址的變更要等 48 小時；管理權以兩段式移交。
contract AIHubDeposit {
    /// 變更金庫位址，提出後要等這麼久才能生效。
    uint256 public constant TREASURY_DELAY = 48 hours;
    /// 牌價的有效期限最長這麼久。
    uint256 public constant MAX_RATE_VALIDITY = 7 days;
    /// 牌價管理者單次調整的上限，以萬分之一計（2000 = 20%）。
    uint256 public constant MAX_RATE_CHANGE_BPS = 2000;
    /// 牌價管理者兩次改動牌價數值至少相隔這麼久；只延長有效期限不受限制。
    uint256 public constant RATE_CHANGE_COOLDOWN = 1 days;
    /// 牌價的上限，讓折算的乘法不會溢位。
    uint256 public constant MAX_RATE = type(uint128).max;

    uint256 private constant WEI_PER_BOLT = 1e18;
    uint256 private constant BPS = 10_000;

    address public admin;
    address public pendingAdmin;
    address public rateSetter;

    address public treasury;
    address public pendingTreasury;
    /// 待生效的金庫位址最早可以套用的時間（unix 秒）；沒有提案時為 0。
    uint64 public pendingTreasuryAt;

    /// 1 BOLT 折合多少 micro-USD；0 表示尚未設定。
    uint256 public usdMicroPerBolt;
    /// 牌價在這個時間（unix 秒）之後失效。
    uint64 public rateValidUntil;
    /// 牌價數值上次改動的時間（unix 秒）。
    uint64 public rateChangedAt;

    /// 最低儲值，以折算後的 micro-USD 計（內扣手續費前）。
    uint256 public minDepositUsdMicro;
    bool public paused;
    /// 已成功的入金筆數，也是最後一筆入金的序號。
    uint256 public seq;

    /// @param account 入帳的 AIHub 帳號（CAFECA 身分地址）
    /// @param payer 付款的地址
    /// @param amountWei 收到的 BOLT（wei）
    /// @param usdMicro 依 `rate` 折算的金額（micro-USD，內扣手續費前）
    /// @param rate 折算用的牌價
    /// @param seq 這個合約的第幾筆入金，從 1 開始
    event Deposited(address indexed account, address indexed payer, uint256 amountWei, uint256 usdMicro, uint256 rate, uint256 seq);
    event RateSet(uint256 usdMicroPerBolt, uint64 validUntil, address indexed by);
    event RateSetterSet(address indexed rateSetter);
    event MinDepositSet(uint256 minDepositUsdMicro);
    event PausedSet(bool paused);
    event TreasuryProposed(address indexed treasury, uint64 effectiveAt);
    event TreasuryProposalCancelled(address indexed treasury);
    event TreasurySet(address indexed treasury);
    event AdminProposed(address indexed admin);
    event AdminSet(address indexed admin);
    event StrayForwarded(uint256 amountWei);

    error NotAdmin();
    error NotPendingAdmin();
    error NotRateAuthority();
    error ZeroAddress();
    error DepositsPaused();
    error RateExpired();
    error BelowMinimumDeposit(uint256 usdMicro, uint256 minDepositUsdMicro);
    error BelowQuote(uint256 usdMicro, uint256 minUsdMicro);
    error TreasuryRejected();
    error BadRate();
    error BadValidUntil();
    error RateNotSet();
    error RateChangeTooLarge();
    error RateChangeTooSoon();
    error NoPendingTreasury();
    error TreasuryNotReady(uint64 effectiveAt);

    modifier onlyAdmin() {
        if (msg.sender != admin) revert NotAdmin();
        _;
    }

    /// @param admin_ 管理者
    /// @param treasury_ 金庫：收下所有入金的 BOLT
    /// @param rateSetter_ 牌價管理者；可以是零位址，表示只有管理者能設定牌價
    /// @param minDepositUsdMicro_ 最低儲值（micro-USD）
    /// @dev 牌價在部署後由管理者以 `setRate` 設定；設定前入金一律失敗。
    constructor(address admin_, address treasury_, address rateSetter_, uint256 minDepositUsdMicro_) {
        if (admin_ == address(0) || treasury_ == address(0)) revert ZeroAddress();
        admin = admin_;
        treasury = treasury_;
        rateSetter = rateSetter_;
        minDepositUsdMicro = minDepositUsdMicro_;
        emit AdminSet(admin_);
        emit TreasurySet(treasury_);
        emit RateSetterSet(rateSetter_);
        emit MinDepositSet(minDepositUsdMicro_);
    }

    // ---- 入金 ----

    /// @notice 替 `account` 儲值。附帶的 BOLT 全數轉給金庫。
    /// @param account 入帳的 AIHub 帳號；額度依它入帳，不看付款人
    /// @param minUsdMicro 付款者能接受的最低折算金額（micro-USD）；牌價在交易上鏈前被調低時，
    ///        交易失敗而不是少拿額度。填 0 表示不設下限
    /// @return usdMicro 折算金額（micro-USD，內扣手續費前）
    function deposit(address account, uint256 minUsdMicro) external payable returns (uint256 usdMicro) {
        if (paused) revert DepositsPaused();
        if (account == address(0)) revert ZeroAddress();
        // 尚未設定牌價時 rateValidUntil 為 0，同樣在這裡失敗
        if (block.timestamp > rateValidUntil) revert RateExpired();

        uint256 rate = usdMicroPerBolt;
        usdMicro = (msg.value * rate) / WEI_PER_BOLT;
        if (usdMicro < minDepositUsdMicro) revert BelowMinimumDeposit(usdMicro, minDepositUsdMicro);
        if (usdMicro < minUsdMicro) revert BelowQuote(usdMicro, minUsdMicro);

        uint256 n = ++seq;
        emit Deposited(account, msg.sender, msg.value, usdMicro, rate, n);

        (bool ok, ) = treasury.call{value: msg.value}("");
        if (!ok) revert TreasuryRejected();
    }

    /// @notice 依目前牌價折算 `amountWei` 的 BOLT；不檢查暫停、有效期限與最低儲值。
    function quote(uint256 amountWei) external view returns (uint256 usdMicro) {
        return (amountWei * usdMicroPerBolt) / WEI_PER_BOLT;
    }

    /// @notice 現在送出 `amountWei` 的入金是否會被接受（不含 `minUsdMicro` 與金庫收款的檢查）。
    function depositable(uint256 amountWei) external view returns (bool) {
        if (paused || block.timestamp > rateValidUntil) return false;
        return (amountWei * usdMicroPerBolt) / WEI_PER_BOLT >= minDepositUsdMicro;
    }

    /// @notice 把被強制送進合約的 BOLT（例如自毀合約的餘額）轉給金庫；不會入帳給任何帳號。
    function forwardStray() external {
        uint256 amount = address(this).balance;
        emit StrayForwarded(amount);
        (bool ok, ) = treasury.call{value: amount}("");
        if (!ok) revert TreasuryRejected();
    }

    // ---- 牌價 ----

    /// @notice 設定牌價與有效期限。
    /// @dev 管理者可以設定任何牌價。牌價管理者只能在已有牌價時調整，幅度不超過
    ///      `MAX_RATE_CHANGE_BPS`，且距離上次改動至少 `RATE_CHANGE_COOLDOWN`；牌價不變、
    ///      只延長有效期限則隨時可以。
    /// @param usdMicroPerBolt_ 1 BOLT 折合多少 micro-USD
    /// @param validUntil 牌價失效的時間（unix 秒），最晚是現在起 `MAX_RATE_VALIDITY`
    function setRate(uint256 usdMicroPerBolt_, uint64 validUntil) external {
        if (usdMicroPerBolt_ == 0 || usdMicroPerBolt_ > MAX_RATE) revert BadRate();
        if (validUntil <= block.timestamp || validUntil > block.timestamp + MAX_RATE_VALIDITY) revert BadValidUntil();

        uint256 current = usdMicroPerBolt;
        if (msg.sender == admin) {
            // 不受幅度與間隔限制
        } else if (msg.sender == rateSetter && msg.sender != address(0)) {
            if (current == 0) revert RateNotSet();
            if (usdMicroPerBolt_ != current) {
                uint256 diff = usdMicroPerBolt_ > current ? usdMicroPerBolt_ - current : current - usdMicroPerBolt_;
                if (diff * BPS > current * MAX_RATE_CHANGE_BPS) revert RateChangeTooLarge();
                if (block.timestamp < uint256(rateChangedAt) + RATE_CHANGE_COOLDOWN) revert RateChangeTooSoon();
            }
        } else {
            revert NotRateAuthority();
        }

        if (usdMicroPerBolt_ != current) {
            usdMicroPerBolt = usdMicroPerBolt_;
            rateChangedAt = uint64(block.timestamp);
        }
        rateValidUntil = validUntil;
        emit RateSet(usdMicroPerBolt_, validUntil, msg.sender);
    }

    /// @notice 指定牌價管理者；零位址表示撤除。
    function setRateSetter(address rateSetter_) external onlyAdmin {
        rateSetter = rateSetter_;
        emit RateSetterSet(rateSetter_);
    }

    // ---- 管理 ----

    function setMinDepositUsdMicro(uint256 minDepositUsdMicro_) external onlyAdmin {
        minDepositUsdMicro = minDepositUsdMicro_;
        emit MinDepositSet(minDepositUsdMicro_);
    }

    function setPaused(bool paused_) external onlyAdmin {
        paused = paused_;
        emit PausedSet(paused_);
    }

    /// @notice 提出新的金庫位址，`TREASURY_DELAY` 之後才能以 `applyTreasury` 套用。
    ///         再提一次會取代先前的提案並重新計時。
    function proposeTreasury(address treasury_) external onlyAdmin {
        if (treasury_ == address(0)) revert ZeroAddress();
        pendingTreasury = treasury_;
        pendingTreasuryAt = uint64(block.timestamp + TREASURY_DELAY);
        emit TreasuryProposed(treasury_, pendingTreasuryAt);
    }

    function cancelTreasury() external onlyAdmin {
        address proposed = pendingTreasury;
        if (proposed == address(0)) revert NoPendingTreasury();
        pendingTreasury = address(0);
        pendingTreasuryAt = 0;
        emit TreasuryProposalCancelled(proposed);
    }

    function applyTreasury() external onlyAdmin {
        address proposed = pendingTreasury;
        if (proposed == address(0)) revert NoPendingTreasury();
        if (block.timestamp < pendingTreasuryAt) revert TreasuryNotReady(pendingTreasuryAt);
        treasury = proposed;
        pendingTreasury = address(0);
        pendingTreasuryAt = 0;
        emit TreasurySet(proposed);
    }

    /// @notice 提名新的管理者，對方以 `acceptAdmin` 接受後才生效；提名零位址表示取消。
    function proposeAdmin(address admin_) external onlyAdmin {
        pendingAdmin = admin_;
        emit AdminProposed(admin_);
    }

    function acceptAdmin() external {
        if (msg.sender != pendingAdmin || msg.sender == address(0)) revert NotPendingAdmin();
        admin = msg.sender;
        pendingAdmin = address(0);
        emit AdminSet(msg.sender);
    }
}
