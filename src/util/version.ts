import { readFileSync } from "node:fs";

export function readPackageVersion(): string {
	try {
		const packageJsonUrl = new URL("../../package.json", import.meta.url);
		const packageJson = JSON.parse(readFileSync(packageJsonUrl, "utf8")) as {
			version?: unknown;
		};
		return typeof packageJson.version === "string"
			? packageJson.version
			: "unknown";
	} catch {
		return "unknown";
	}
}
