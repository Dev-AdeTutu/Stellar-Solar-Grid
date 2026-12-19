const { ethers } = require("hardhat");

async function main() {
  if (process.env.ALLOW_DEPRECATED_POLYGON_ZKEVM !== "true") {
    throw new Error("Polygon zkEVM is deprecated. Polygon reports its Mainnet Beta sequencer sunset on 2026-07-03. Set ALLOW_DEPRECATED_POLYGON_ZKEVM=true only after independently confirming the target testnet is active and deployment is intended.");
  }
  if (!process.env.POLYGON_ZK_DEPLOYER_PRIVATE_KEY) {
    throw new Error("POLYGON_ZK_DEPLOYER_PRIVATE_KEY is required and must remain private.");
  }

  const expectedChainId = Number(process.env.POLYGON_ZK_CHAIN_ID || 2442);
  const network = await ethers.provider.getNetwork();
  if (Number(network.chainId) !== expectedChainId || expectedChainId !== 2442) {
    throw new Error(`Refusing deployment: connected chain ID ${network.chainId}, configured Polygon zkEVM Cardona ID ${expectedChainId}; expected 2442.`);
  }

  const latest = await ethers.provider.getBlock("latest");
  if (!latest || Date.now() / 1000 - Number(latest.timestamp) > 60 * 60) {
    throw new Error("Refusing deployment: Cardona has not produced a recent block; the testnet may be sunset or unavailable.");
  }

  const Marketplace = await ethers.getContractFactory("EnergyServiceMarketplace");
  const marketplace = await Marketplace.deploy();
  await marketplace.waitForDeployment();
  const address = await marketplace.getAddress();
  const receipt = await marketplace.deploymentTransaction().wait();
  console.log(JSON.stringify({
    contract: "EnergyServiceMarketplace",
    address,
    chainId: Number(network.chainId),
    transactionHash: receipt.hash,
    blockNumber: receipt.blockNumber,
    gasUsed: receipt.gasUsed.toString(),
    deployer: (await ethers.getSigners())[0].address,
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
