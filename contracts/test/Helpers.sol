// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// Info: (20261219 - Luphia) 測試用：沒有 receive，收到 BOLT 會還原。
contract RejectingTreasury {}

/// Info: (20261219 - Luphia) 測試用：收款時寫入儲存空間的合約金庫（模擬合約帳戶較耗 gas 的收款邏輯）。
contract RecordingTreasury {
    uint256 public received;
    uint256 public count;

    receive() external payable {
        received += msg.value;
        count += 1;
    }
}

/// Info: (20261219 - Luphia) 測試用：以合約的身分對外呼叫（模擬合約帳戶擔任管理者或付款者）。
contract Account {
    error CallFailed(bytes reason);

    receive() external payable {}

    function execute(address to, uint256 value, bytes calldata data) external payable returns (bytes memory) {
        (bool ok, bytes memory ret) = to.call{value: value}(data);
        if (!ok) revert CallFailed(ret);
        return ret;
    }
}

/// Info: (20261219 - Luphia) 測試用：建構時自毀，把餘額強制送進目標位址（繞過對方沒有 receive）。
contract ForceSend {
    constructor(address payable to) payable {
        selfdestruct(to);
    }
}
