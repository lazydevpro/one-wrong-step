# One Wrong Step: contracts

Hardhat project for the confidential game contracts on Zama FHEVM. See the [main README](../README.md) for the game, the
confidentiality design and the fairness model.

| Contract                                                   | Purpose                                                                                                                                                                    |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`contracts/OneWrongStep.sol`](contracts/OneWrongStep.sol) | The game: encrypted board (`FHE.randEuint8`), FHE trap checks, KMS-verified results, confidential ERC-7984 stakes and payouts, session keys, post-game board verification. |
| [`contracts/Faucet.sol`](contracts/Faucet.sol)             | Test tokens in one transaction: mints Zama's mock USDT and wraps it into the caller's cUSDT.                                                                               |
| [`contracts/mocks/`](contracts/mocks/)                     | Local stand-ins for Zama's Sepolia USDT and cUSDT, used by the tests only.                                                                                                 |

## Commands

```bash
npm install
npm test                 # 18 tests on the FHEVM mock
npm run coverage         # solidity-coverage: 100% statements / functions / lines, 98% branches
npm run lint             # solhint + eslint + prettier
npx hardhat --network sepolia ows:verify --game <id>   # read-only fairness audit of a finished round
npx hardhat --network sepolia ows:smoke                # plays a real round through Zama's relayer + KMS
```

## Deploy

Keys are stored with Hardhat's `vars` (outside the repo):

```bash
npx hardhat vars set PRIVATE_KEY
npm run deploy:sepolia                              # game + faucet, seeds the bankroll, writes ../prototype/chain-config.js
npm run verify:sourcify -- <address> OneWrongStep   # Sourcify exact-match verification
```

`deployments/sepolia/` keeps the deployment records and the exact compiler input, which is what makes the Sourcify
verification reproducible.

Started from Zama's [fhevm-hardhat-template](https://github.com/zama-ai/fhevm-hardhat-template); its license is kept in
[`LICENSE.zama-template`](LICENSE.zama-template). The game contracts are MIT.
