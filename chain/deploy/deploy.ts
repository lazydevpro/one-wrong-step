import { DeployFunction } from "hardhat-deploy/types";
import { HardhatRuntimeEnvironment } from "hardhat/types";
import { SEPOLIA_TOKENS, writeFrontendConfig } from "../scripts/frontend-config";

const MAX_STAKE = 1_000n * 10n ** 6n; // 1,000 cUSDT
const BANKROLL = BigInt(process.env.BANKROLL ?? "1000000") * 10n ** 6n; // default 1M cUSDT (one mint call)

/** Mint test USDT → approve → wrap straight into the game's cUSDT balance (the house bankroll). */
export async function seedBankroll(
  hre: HardhatRuntimeEnvironment,
  gameAddr: string,
  usdtAddr: string,
  cusdtAddr: string,
) {
  if (BANKROLL === 0n || hre.network.name === "hardhat") return;
  const { deployer } = await hre.getNamedAccounts();
  await hre.fhevm.initializeCLIApi(); // boots the FHEVM mock on local networks (no-op cost on Sepolia)
  const signer = await hre.ethers.getSigner(deployer);
  const usdt = new hre.ethers.Contract(
    usdtAddr,
    ["function mint(address,uint256)", "function approve(address,uint256) returns (bool)"],
    signer,
  );
  const cusdt = new hre.ethers.Contract(cusdtAddr, ["function wrap(address,uint256) returns (bytes32)"], signer);
  await (await usdt.mint(deployer, BANKROLL)).wait();
  await (await usdt.approve(cusdtAddr, BANKROLL)).wait();
  await (await cusdt.wrap(gameAddr, BANKROLL)).wait();
  console.log(`Bankroll of ${gameAddr} seeded with ${BANKROLL / 10n ** 6n} cUSDT`);
}

/** Test tokens: Zama's mocks on Sepolia, fresh mocks on local networks. */
export async function tokens(hre: HardhatRuntimeEnvironment) {
  if (hre.network.name === "sepolia") return SEPOLIA_TOKENS;
  const { deployer } = await hre.getNamedAccounts();
  const { deploy } = hre.deployments;
  const USDT = (await deploy("MockUSDT", { from: deployer, log: true })).address;
  const cUSDT = (await deploy("MockConfidentialUSDT", { from: deployer, args: [USDT], log: true })).address;
  return { USDT, cUSDT };
}

const func: DeployFunction = async function (hre: HardhatRuntimeEnvironment) {
  const { deployer } = await hre.getNamedAccounts();
  const { deploy } = hre.deployments;
  const { USDT, cUSDT } = await tokens(hre);

  const game = await deploy("OneWrongStep", { from: deployer, args: [cUSDT, MAX_STAKE], log: true });
  console.log(`OneWrongStep: ${game.address}  (token ${cUSDT})`);
  // One-transaction test-token faucet (mint mock USDT + wrap into the caller's cUSDT).
  await deploy("Faucet", { from: deployer, args: [USDT, cUSDT], log: true });

  if (game.newlyDeployed) await seedBankroll(hre, game.address, USDT, cUSDT);
  if (hre.network.name === "sepolia") await writeFrontendConfig(hre, { USDT, cUSDT });
};
export default func;
func.id = "deploy_one_wrong_step";
func.tags = ["OneWrongStep"];
