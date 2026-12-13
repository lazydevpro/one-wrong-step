import { DeployFunction } from "hardhat-deploy/types";
import { HardhatRuntimeEnvironment } from "hardhat/types";
import { writeFrontendConfig } from "../scripts/frontend-config";
import { seedBankroll, tokens } from "./deploy";

// Detective mode: same game plus private FHE clues. Multipliers are priced for a player who follows the clues
// (3 % edge against a greedy detective, see docs/plans/detective.md); override with env vars to deploy another table.
//   npx hardhat deploy --network sepolia --tags Detective
const MAX_STAKE = 1_000n * 10n ** 6n; // 1,000 cUSDT
const EASY_FACTOR_BPS = BigInt(process.env.DETECTIVE_EASY_BPS ?? "11222");
const HARD_FACTOR_BPS = BigInt(process.env.DETECTIVE_HARD_BPS ?? "15353");

const func: DeployFunction = async function (hre: HardhatRuntimeEnvironment) {
  const { deployer } = await hre.getNamedAccounts();
  const { deploy } = hre.deployments;
  const { USDT, cUSDT } = await tokens(hre);

  const game = await deploy("OneWrongStepDetective", {
    from: deployer,
    args: [cUSDT, MAX_STAKE, EASY_FACTOR_BPS, HARD_FACTOR_BPS],
    log: true,
  });
  console.log(`OneWrongStepDetective: ${game.address}  (×${EASY_FACTOR_BPS} / ×${HARD_FACTOR_BPS} bps)`);
  if (game.newlyDeployed) await seedBankroll(hre, game.address, USDT, cUSDT);
  if (hre.network.name === "sepolia") await writeFrontendConfig(hre, { USDT, cUSDT });
};
export default func;
func.id = "deploy_one_wrong_step_detective";
func.tags = ["Detective"];
