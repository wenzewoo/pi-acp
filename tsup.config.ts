import { defineConfig } from "tsup";

export default defineConfig({
	entry: {
		bin: "src/bin.ts",
		index: "src/index.ts",
	},
	format: ["esm"],
	target: "node22",
	platform: "node",
	splitting: true,
	sourcemap: true,
	clean: true,
	external: ["@earendil-works/pi-coding-agent", "@agentclientprotocol/sdk", "semver", "typebox"],
});
