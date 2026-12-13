// Source verification on Sourcify (API v2, no API key needed).
//   node scripts/verify-sourcify.mjs <address> [ContractName=OneWrongStep]   (run from chain/)
// hardhat-verify still calls Sourcify's removed v1 API, so this posts the exact solc input that hardhat-deploy
// saved at deploy time (deployments/sepolia/solcInputs), which guarantees a byte-for-byte match.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const chainDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const [address, name = "OneWrongStep"] = process.argv.slice(2);
if (!address) {
  console.error("usage: node scripts/verify-sourcify.mjs <address> [OneWrongStep|Faucet]");
  process.exit(1);
}
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(chainDir, rel), "utf8"));
const deployment = readJson(`deployments/sepolia/${name}.json`);
const stdJsonInput = readJson(`deployments/sepolia/solcInputs/${deployment.solcInputHash}.json`);
const compilerVersion = JSON.parse(deployment.metadata).compiler.version;
const headers = { "content-type": "application/json", "user-agent": "hardhat-deploy-verifier/1.0" };
const base = "https://sourcify.dev/server";

const submit = await fetch(`${base}/v2/verify/11155111/${address}`, {
  method: "POST",
  headers,
  body: JSON.stringify({ stdJsonInput, compilerVersion, contractIdentifier: `contracts/${name}.sol:${name}` }),
});
const job = await submit.json();
console.log("submit", submit.status, JSON.stringify(job).slice(0, 300));
if (job.verificationId) {
  let done = false;
  for (let i = 0; i < 40 && !done; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5000));
    const s = await (await fetch(`${base}/v2/verify/${job.verificationId}`, { headers })).json();
    if (s.isJobCompleted) {
      console.log("job", JSON.stringify({ contract: s.contract, error: s.error }).slice(0, 600));
      done = true;
    }
  }
  if (!done) console.log("timed out waiting for the verification job");
}
