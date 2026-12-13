import { loadAppConfig } from "@catalyst/core/apps";
import { toYaml } from "@catalyst/core/yaml";
import { helmCharts } from "@catalyst/versions/versions";
import { checkIscsiDirPatch } from "@catalyst/shared-apps/truenas-csi/iscsi-dir-patch";

const usage = `Usage: bun run check-truenas-csi

Renders the truenas-csi chart with the platform cluster's values (helm template,
developer/CI tool only) and fails when the node DaemonSet no longer carries the
hostPath volume the iscsi-dir post-renderer patch changes.`;

if (process.argv.includes("--help")) {
  console.error(usage);
  process.exit(0);
}

const config = await loadAppConfig("truenas-csi.ts", "platform");
const release = config.helmReleases?.find(
  (candidate) => candidate.chart === "truenasCsi",
);

if (release === undefined || release.postRenderers === undefined) {
  throw new Error(
    "The platform truenas-csi app has no truenasCsi release with postRenderers",
  );
}

const entry = helmCharts.truenasCsi;
const proc = Bun.spawn(
  [
    "helm",
    "template",
    release.releaseName,
    entry.chart,
    "--repo",
    entry.repo,
    "--version",
    entry.version,
    "--namespace",
    config.namespace ?? config.name,
    "--values",
    "-",
  ],
  { stdin: "pipe", stdout: "pipe", stderr: "inherit" },
);

proc.stdin.write(toYaml(release.values ?? {}));
proc.stdin.end();

const [manifests, exitCode] = await Promise.all([
  new Response(proc.stdout).text(),
  proc.exited,
]);

if (exitCode !== 0) {
  throw new Error("helm template failed for truenas-csi");
}

const status = checkIscsiDirPatch(manifests);

console.log(
  status === "needed"
    ? "truenas-csi: the iscsi-dir volume is present and the patch applies"
    : "truenas-csi: the chart already uses DirectoryOrCreate for iscsi-dir; drop the post-renderer patch",
);
