// Info: (20261219 - Luphia) 由 contracts/build.mjs 產生，請勿手動修改。來源：contracts/src/AIHubDeposit.sol（solc 0.8.30）。
export const aihubDepositAbi = [
  {
    "inputs": [
      {
        "internalType": "address",
        "name": "admin_",
        "type": "address"
      },
      {
        "internalType": "address",
        "name": "treasury_",
        "type": "address"
      },
      {
        "internalType": "address",
        "name": "rateSetter_",
        "type": "address"
      },
      {
        "internalType": "uint256",
        "name": "minDepositUsdMicro_",
        "type": "uint256"
      }
    ],
    "stateMutability": "nonpayable",
    "type": "constructor"
  },
  {
    "inputs": [],
    "name": "BadRate",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "BadValidUntil",
    "type": "error"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "usdMicro",
        "type": "uint256"
      },
      {
        "internalType": "uint256",
        "name": "minDepositUsdMicro",
        "type": "uint256"
      }
    ],
    "name": "BelowMinimumDeposit",
    "type": "error"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "usdMicro",
        "type": "uint256"
      },
      {
        "internalType": "uint256",
        "name": "minUsdMicro",
        "type": "uint256"
      }
    ],
    "name": "BelowQuote",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "DepositsPaused",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NoPendingTreasury",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NotAdmin",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NotPendingAdmin",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NotRateAuthority",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "RateChangeTooLarge",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "RateChangeTooSoon",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "RateExpired",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "RateNotSet",
    "type": "error"
  },
  {
    "inputs": [
      {
        "internalType": "uint64",
        "name": "effectiveAt",
        "type": "uint64"
      }
    ],
    "name": "TreasuryNotReady",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "TreasuryRejected",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "ZeroAddress",
    "type": "error"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "address",
        "name": "admin",
        "type": "address"
      }
    ],
    "name": "AdminProposed",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "address",
        "name": "admin",
        "type": "address"
      }
    ],
    "name": "AdminSet",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "address",
        "name": "account",
        "type": "address"
      },
      {
        "indexed": true,
        "internalType": "address",
        "name": "payer",
        "type": "address"
      },
      {
        "indexed": false,
        "internalType": "uint256",
        "name": "amountWei",
        "type": "uint256"
      },
      {
        "indexed": false,
        "internalType": "uint256",
        "name": "usdMicro",
        "type": "uint256"
      },
      {
        "indexed": false,
        "internalType": "uint256",
        "name": "rate",
        "type": "uint256"
      },
      {
        "indexed": false,
        "internalType": "uint256",
        "name": "seq",
        "type": "uint256"
      }
    ],
    "name": "Deposited",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": false,
        "internalType": "uint256",
        "name": "minDepositUsdMicro",
        "type": "uint256"
      }
    ],
    "name": "MinDepositSet",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": false,
        "internalType": "bool",
        "name": "paused",
        "type": "bool"
      }
    ],
    "name": "PausedSet",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": false,
        "internalType": "uint256",
        "name": "usdMicroPerBolt",
        "type": "uint256"
      },
      {
        "indexed": false,
        "internalType": "uint64",
        "name": "validUntil",
        "type": "uint64"
      },
      {
        "indexed": true,
        "internalType": "address",
        "name": "by",
        "type": "address"
      }
    ],
    "name": "RateSet",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "address",
        "name": "rateSetter",
        "type": "address"
      }
    ],
    "name": "RateSetterSet",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": false,
        "internalType": "uint256",
        "name": "amountWei",
        "type": "uint256"
      }
    ],
    "name": "StrayForwarded",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "address",
        "name": "treasury",
        "type": "address"
      }
    ],
    "name": "TreasuryProposalCancelled",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "address",
        "name": "treasury",
        "type": "address"
      },
      {
        "indexed": false,
        "internalType": "uint64",
        "name": "effectiveAt",
        "type": "uint64"
      }
    ],
    "name": "TreasuryProposed",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "address",
        "name": "treasury",
        "type": "address"
      }
    ],
    "name": "TreasurySet",
    "type": "event"
  },
  {
    "inputs": [],
    "name": "MAX_RATE",
    "outputs": [
      {
        "internalType": "uint256",
        "name": "",
        "type": "uint256"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "MAX_RATE_CHANGE_BPS",
    "outputs": [
      {
        "internalType": "uint256",
        "name": "",
        "type": "uint256"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "MAX_RATE_VALIDITY",
    "outputs": [
      {
        "internalType": "uint256",
        "name": "",
        "type": "uint256"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "RATE_CHANGE_COOLDOWN",
    "outputs": [
      {
        "internalType": "uint256",
        "name": "",
        "type": "uint256"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "TREASURY_DELAY",
    "outputs": [
      {
        "internalType": "uint256",
        "name": "",
        "type": "uint256"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "acceptAdmin",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "admin",
    "outputs": [
      {
        "internalType": "address",
        "name": "",
        "type": "address"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "applyTreasury",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "cancelTreasury",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "address",
        "name": "account",
        "type": "address"
      },
      {
        "internalType": "uint256",
        "name": "minUsdMicro",
        "type": "uint256"
      }
    ],
    "name": "deposit",
    "outputs": [
      {
        "internalType": "uint256",
        "name": "usdMicro",
        "type": "uint256"
      }
    ],
    "stateMutability": "payable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "amountWei",
        "type": "uint256"
      }
    ],
    "name": "depositable",
    "outputs": [
      {
        "internalType": "bool",
        "name": "",
        "type": "bool"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "forwardStray",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "minDepositUsdMicro",
    "outputs": [
      {
        "internalType": "uint256",
        "name": "",
        "type": "uint256"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "paused",
    "outputs": [
      {
        "internalType": "bool",
        "name": "",
        "type": "bool"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "pendingAdmin",
    "outputs": [
      {
        "internalType": "address",
        "name": "",
        "type": "address"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "pendingTreasury",
    "outputs": [
      {
        "internalType": "address",
        "name": "",
        "type": "address"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "pendingTreasuryAt",
    "outputs": [
      {
        "internalType": "uint64",
        "name": "",
        "type": "uint64"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "address",
        "name": "admin_",
        "type": "address"
      }
    ],
    "name": "proposeAdmin",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "address",
        "name": "treasury_",
        "type": "address"
      }
    ],
    "name": "proposeTreasury",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "amountWei",
        "type": "uint256"
      }
    ],
    "name": "quote",
    "outputs": [
      {
        "internalType": "uint256",
        "name": "usdMicro",
        "type": "uint256"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "rateChangedAt",
    "outputs": [
      {
        "internalType": "uint64",
        "name": "",
        "type": "uint64"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "rateSetter",
    "outputs": [
      {
        "internalType": "address",
        "name": "",
        "type": "address"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "rateValidUntil",
    "outputs": [
      {
        "internalType": "uint64",
        "name": "",
        "type": "uint64"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "seq",
    "outputs": [
      {
        "internalType": "uint256",
        "name": "",
        "type": "uint256"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "minDepositUsdMicro_",
        "type": "uint256"
      }
    ],
    "name": "setMinDepositUsdMicro",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "bool",
        "name": "paused_",
        "type": "bool"
      }
    ],
    "name": "setPaused",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "usdMicroPerBolt_",
        "type": "uint256"
      },
      {
        "internalType": "uint64",
        "name": "validUntil",
        "type": "uint64"
      }
    ],
    "name": "setRate",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "address",
        "name": "rateSetter_",
        "type": "address"
      }
    ],
    "name": "setRateSetter",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "treasury",
    "outputs": [
      {
        "internalType": "address",
        "name": "",
        "type": "address"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "usdMicroPerBolt",
    "outputs": [
      {
        "internalType": "uint256",
        "name": "",
        "type": "uint256"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  }
] as const;

/** Info: (20261219 - Luphia) 部署用的位元組碼（建構子參數接在後面） */
export const aihubDepositBytecode = "0x608060405234801561000f575f5ffd5b5060405161125f38038061125f83398101604081905261002e9161018c565b6001600160a01b038416158061004b57506001600160a01b038316155b156100695760405163d92e233d60e01b815260040160405180910390fd5b5f80546001600160a01b03199081166001600160a01b0387811691821784556003805484168883161790556002805490931690861617909155600783905560405190917f8fe72c3e0020beb3234e76ae6676fa576fbfcae600af1c4fea44784cf0db329c91a26040516001600160a01b038416907f3c864541ef71378c6229510ed90f376565ee42d9c5e0904a984a9e863e6db44f905f90a26040516001600160a01b038316907f60458f5f00e5e50a8d106acd7c49b82b09c6574527ad3db061c539db920ef213905f90a26040518181527fc50a7f0bdf88c216b2541b0bdea26f22305460e39ffc672ec1a7501732c5ba819060200160405180910390a1505050506101d4565b80516001600160a01b0381168114610187575f5ffd5b919050565b5f5f5f5f6080858703121561019f575f5ffd5b6101a885610171565b93506101b660208601610171565b92506101c460408601610171565b6060959095015193969295505050565b61107e806101e15f395ff3fe6080604052600436106101c5575f3560e01c8063646e3494116100f2578063977fc3d711610092578063f110ed6711610062578063f110ed67146104cc578063f265d351146104eb578063f851a4401461050a578063fe87bb5414610528575f5ffd5b8063977fc3d714610467578063a766263c1461047d578063c24dbebd14610493578063ed1bd76c146104ad575f5ffd5b80636eaa7ba2116100cd5780636eaa7ba2146103ff57806375ae889c146104155780638d1c29bc14610434578063976d967414610453575f5ffd5b8063646e3494146103c05780636857ab40146103d55780636ab39c4f146103ea575f5ffd5b80632ed6b75d1161016857806347e7ef241161013857806347e7ef24146103515780634d19e5ce146103645780635c975abb1461037857806361d027b3146103a1575f5ffd5b80632ed6b75d146102d95780632ffbfe80146102f8578063320b4c7b1461030c578063374c71851461032b575f5ffd5b806316c38b3c116101a357806316c38b3c1461021d5780631bf802651461023c578063267822471461027f578063286ccf04146102b6575f5ffd5b80630e18b681146101c95780630ed87d1e146101df578063147bf6c4146101fe575b5f5ffd5b3480156101d4575f5ffd5b506101dd610547565b005b3480156101ea575f5ffd5b506101dd6101f9366004610f24565b6105c5565b348015610209575f5ffd5b506101dd610218366004610f56565b61062b565b348015610228575f5ffd5b506101dd610237366004610f76565b61069e565b348015610247575f5ffd5b5060065461026290600160401b90046001600160401b031681565b6040516001600160401b0390911681526020015b60405180910390f35b34801561028a575f5ffd5b5060015461029e906001600160a01b031681565b6040516001600160a01b039091168152602001610276565b3480156102c1575f5ffd5b506102cb60055481565b604051908152602001610276565b3480156102e4575f5ffd5b5060045461029e906001600160a01b031681565b348015610303575f5ffd5b506101dd610709565b348015610317575f5ffd5b50600654610262906001600160401b031681565b348015610336575f5ffd5b5060045461026290600160a01b90046001600160401b031681565b6102cb61035f366004610f95565b610806565b34801561036f575f5ffd5b506101dd6109e1565b348015610383575f5ffd5b506008546103919060ff1681565b6040519015158152602001610276565b3480156103ac575f5ffd5b5060035461029e906001600160a01b031681565b3480156103cb575f5ffd5b506102cb6107d081565b3480156103e0575f5ffd5b506102cb60095481565b3480156103f5575f5ffd5b506102cb60075481565b34801561040a575f5ffd5b506102cb6201518081565b348015610420575f5ffd5b506101dd61042f366004610f56565b610a7b565b34801561043f575f5ffd5b5061039161044e366004610f24565b610aee565b34801561045e575f5ffd5b506101dd610b43565b348015610472575f5ffd5b506102cb6202a30081565b348015610488575f5ffd5b506102cb62093a8081565b34801561049e575f5ffd5b506102cb6001600160801b0381565b3480156104b8575f5ffd5b506102cb6104c7366004610f24565b610bec565b3480156104d7575f5ffd5b506101dd6104e6366004610f56565b610c14565b3480156104f6575f5ffd5b5060025461029e906001600160a01b031681565b348015610515575f5ffd5b505f5461029e906001600160a01b031681565b348015610533575f5ffd5b506101dd610542366004610fbd565b610cfe565b6001546001600160a01b03163314158061055f575033155b1561057d5760405163058d9a1b60e01b815260040160405180910390fd5b5f8054336001600160a01b0319918216811783556001805490921690915560405190917f8fe72c3e0020beb3234e76ae6676fa576fbfcae600af1c4fea44784cf0db329c91a2565b5f546001600160a01b031633146105ef57604051637bfa4b9f60e01b815260040160405180910390fd5b60078190556040518181527fc50a7f0bdf88c216b2541b0bdea26f22305460e39ffc672ec1a7501732c5ba81906020015b60405180910390a150565b5f546001600160a01b0316331461065557604051637bfa4b9f60e01b815260040160405180910390fd5b600180546001600160a01b0319166001600160a01b0383169081179091556040517fb3d02be8fd3137ed4e02f614411f33344a12a6cb02fbf05ef25c809be1c04e77905f90a250565b5f546001600160a01b031633146106c857604051637bfa4b9f60e01b815260040160405180910390fd5b6008805460ff19168215159081179091556040519081527f40db37ff5c0bdc2c427fbb2078c8f24afea940abac0e3c23bb4ea3bf2da2b21290602001610620565b5f546001600160a01b0316331461073357604051637bfa4b9f60e01b815260040160405180910390fd5b6004546001600160a01b03168061075d576040516312047a6d60e11b815260040160405180910390fd5b600454600160a01b90046001600160401b03164210156107ad5760048054604051638056aee560e01b8152600160a01b9091046001600160401b0316918101919091526024015b60405180910390fd5b600380546001600160a01b0319166001600160a01b038316908117909155600480546001600160e01b03191690556040517f3c864541ef71378c6229510ed90f376565ee42d9c5e0904a984a9e863e6db44f905f90a250565b6008545f9060ff161561082c5760405163deeb694360e01b815260040160405180910390fd5b6001600160a01b0383166108535760405163d92e233d60e01b815260040160405180910390fd5b6006546001600160401b031642111561087f57604051630d3ef08360e21b815260040160405180910390fd5b600554670de0b6b3a7640000610895823461100a565b61089f9190611021565b91506007548210156108d257600754604051631e2be21160e01b81526107a4918491600401918252602082015260400190565b828210156108fc57604051621a73b760e71b815260048101839052602481018490526044016107a4565b5f60095f815461090b90611040565b918290555060408051348152602081018690529081018490526060810182905290915033906001600160a01b038716907ff3b2a76575670b4eff5a4ad3639d40d32f7ca987adac169e6f9b89a3ab857d279060800160405180910390a36003546040515f916001600160a01b03169034908381818185875af1925050503d805f81146109b2576040519150601f19603f3d011682016040523d82523d5f602084013e6109b7565b606091505b50509050806109d857604051629ee5bb60e01b815260040160405180910390fd5b50505092915050565b5f546001600160a01b03163314610a0b57604051637bfa4b9f60e01b815260040160405180910390fd5b6004546001600160a01b031680610a35576040516312047a6d60e11b815260040160405180910390fd5b600480546001600160e01b03191690556040516001600160a01b038216907fc69f03cb93d3f08ce1300ef123825580d383f53f4b93ea055ebfd83edbd92db2905f90a250565b5f546001600160a01b03163314610aa557604051637bfa4b9f60e01b815260040160405180910390fd5b600280546001600160a01b0319166001600160a01b0383169081179091556040517f60458f5f00e5e50a8d106acd7c49b82b09c6574527ad3db061c539db920ef213905f90a250565b6008545f9060ff1680610b0b57506006546001600160401b031642115b15610b1757505f919050565b600754670de0b6b3a764000060055484610b31919061100a565b610b3b9190611021565b101592915050565b60405147808252907f38c3f6843a099a30911170403a85da5580f38f5af2ffdd5b212073fa463668509060200160405180910390a16003546040515f916001600160a01b03169083908381818185875af1925050503d805f8114610bc2576040519150601f19603f3d011682016040523d82523d5f602084013e610bc7565b606091505b5050905080610be857604051629ee5bb60e01b815260040160405180910390fd5b5050565b5f670de0b6b3a764000060055483610c04919061100a565b610c0e9190611021565b92915050565b5f546001600160a01b03163314610c3e57604051637bfa4b9f60e01b815260040160405180910390fd5b6001600160a01b038116610c655760405163d92e233d60e01b815260040160405180910390fd5b600480546001600160a01b0319166001600160a01b038316179055610c8d6202a30042611058565b6004805467ffffffffffffffff60a01b1916600160a01b6001600160401b0393841681029190911791829055604051910490911681526001600160a01b038216907febd2e853a2c8403cb79a08395c9a034dc4fa339d84909c42b2e2bab8418472c29060200160405180910390a250565b811580610d1157506001600160801b0382115b15610d2f5760405163491dee2160e01b815260040160405180910390fd5b42816001600160401b0316111580610d5b5750610d4f62093a8042611058565b816001600160401b0316115b15610d7957604051633fdd22bd60e11b815260040160405180910390fd5b6005545f546001600160a01b03163314610e8d576002546001600160a01b031633148015610da657503315155b15610e7457805f03610dcb5760405163047e3fe760e11b815260040160405180910390fd5b808314610e6f575f818411610de957610de4848361106b565b610df3565b610df3828561106b565b9050610e016107d08361100a565b610e0d6127108361100a565b1115610e2c5760405163c3da84b960e01b815260040160405180910390fd5b600654610e4d906201518090600160401b90046001600160401b0316611058565b421015610e6d5760405163a0b5beff60e01b815260040160405180910390fd5b505b610e8d565b604051632c55e3ff60e21b815260040160405180910390fd5b808314610ec4576005839055600680546fffffffffffffffff00000000000000001916600160401b426001600160401b0316021790555b6006805467ffffffffffffffff19166001600160401b03841690811790915560408051858152602081019290925233917f44c038fe37264368ee6ceb0034625a0e7b9e3a7435a5f9bb7d6d666f9028f65e910160405180910390a2505050565b5f60208284031215610f34575f5ffd5b5035919050565b80356001600160a01b0381168114610f51575f5ffd5b919050565b5f60208284031215610f66575f5ffd5b610f6f82610f3b565b9392505050565b5f60208284031215610f86575f5ffd5b81358015158114610f6f575f5ffd5b5f5f60408385031215610fa6575f5ffd5b610faf83610f3b565b946020939093013593505050565b5f5f60408385031215610fce575f5ffd5b8235915060208301356001600160401b0381168114610feb575f5ffd5b809150509250929050565b634e487b7160e01b5f52601160045260245ffd5b8082028115828204841417610c0e57610c0e610ff6565b5f8261103b57634e487b7160e01b5f52601260045260245ffd5b500490565b5f6001820161105157611051610ff6565b5060010190565b80820180821115610c0e57610c0e610ff6565b81810381811115610c0e57610c0e610ff656" as const;
