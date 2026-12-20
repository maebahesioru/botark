#!/usr/bin/env node
/**
 * Derives Android versionName/versionCode from the desktop package.json.
 *
 * versionName = package.json "version" (semver, e.g. 0.22.1)
 * versionCode = major * 1_000_000 + minor * 1_000 + patch (e.g. 22001)
 *
 * The same formula lives in android/BotArk/app/build.gradle.kts, and Gradle
 * rejects -PbotarkVersionName/-PbotarkVersionCode values that do not match
 * package.json. Prints GitHub Actions output by default:
 *
 *   version_name=0.22.1
 *   version_code=22001
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MAX_MAJOR = 2000;
const MAX_MINOR = 999;
const MAX_PATCH = 999;

export function parseAndroidVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version);
  if (!match) {
    throw new Error(`package.json version '${version}' is not semver (major.minor.patch)`);
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (major > MAX_MAJOR || minor > MAX_MINOR || patch > MAX_PATCH) {
    throw new Error(`package.json version '${version}' is out of range for Android versionCode`);
  }
  return {
    versionName: version,
    versionCode: major * 1_000_000 + minor * 1_000 + patch,
  };
}

export function androidVersionFromPackageJson(text) {
  let pkg;
  try {
    pkg = JSON.parse(text);
  } catch (error) {
    throw new Error(`package.json is not valid JSON: ${error.message}`);
  }
  if (typeof pkg.version !== "string" || pkg.version.length === 0) {
    throw new Error("package.json is missing a string \"version\"");
  }
  return parseAndroidVersion(pkg.version);
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const packageJsonPath = join(root, "package.json");
  const { versionName, versionCode } = androidVersionFromPackageJson(readFileSync(packageJsonPath, "utf8"));
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify({ versionName, versionCode }));
  } else {
    console.log(`version_name=${versionName}`);
    console.log(`version_code=${versionCode}`);
  }
}
