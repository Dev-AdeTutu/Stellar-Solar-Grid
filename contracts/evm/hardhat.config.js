const path = require("node:path");
require("dotenv").config({ path: path.resolve(__dirname, "../../.env") });
require("@nomicfoundation/hardhat-toolbox");

const rpcUrl = process.env.POLYGON_ZK_RPC_URL || "https://rpc.cardona.zkevm-rpc.com";
const chainId = Number(process.env.POLYGON_ZK_CHAIN_ID || 2442);
const deployerKey = process.env.POLYGON_ZK_DEPLOYER_PRIVATE_KEY;

module.exports = {
  solidity: {
    version: "0.8.20",
    settings: { optimizer: { enabled: true, runs: 200 }, viaIR: true },
  },
  paths: {
    sources: "./contracts",
    tests: "./test",
    cache: "./cache",
    artifacts: "./artifacts",
  },
  networks: {
    polygonZkEvmCardona: {
      url: rpcUrl,
      chainId,
      accounts: deployerKey ? [deployerKey] : [],
      gas: "auto",
      gasPrice: "auto",
    },
  },
};
