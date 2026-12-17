import * as pulumi from "@pulumi/pulumi";
import * as random from "@pulumi/random";
import * as truenas from "@pulumi/truenas";
import { site } from "@catalyst/site";

const config = new pulumi.Config();

const poolName = "tank";
const adminUser = "truenas_admin";
const nasGateway = "192.168.53.1";

const tank = truenas.getPoolOutput({ name: poolName });

new truenas.SystemDataset("system-dataset", { pool: tank.name });

const data = new truenas.Dataset(
  "data",
  { name: `${poolName}/data` },
  { protect: true },
);

new truenas.FilesystemPermissions("data", {
  path: data.mountpoint,
  mode: "0755",
  uid: 1000,
  gid: 1000,
});

const aaronGroup = new truenas.Group("aaron", {
  name: "aaron",
  gid: 1000,
  smb: false,
});

const aaronPassword = new random.RandomPassword("aaron-password", {
  length: 32,
  special: false,
});

const aaron = new truenas.User("aaron", {
  username: "aaron",
  fullName: "aaron",
  uid: 1000,
  group: aaronGroup.groupId,
  home: "/var/empty",
  shell: "/usr/sbin/nologin",
  smb: true,
  password: aaronPassword.result,
});

new truenas.NfsShare("data", {
  path: data.mountpoint,
  enabled: true,
  mapallUser: aaron.username,
  mapallGroup: aaronGroup.name,
});

new truenas.SmbShare("data", {
  name: "data",
  path: data.mountpoint,
  purpose: "DEFAULT_SHARE",
  enabled: true,
  ro: true,
  browsable: false,
  options: { aaplNameMangling: true },
});

new truenas.NfsConfig("nfs", { protocols: ["NFSV3", "NFSV4"] });

new truenas.SshConfig("ssh", { tcpport: 22, passwordauth: true });

for (const name of ["cifs", "nfs", "iscsitarget", "ssh"]) {
  new truenas.Service(
    name,
    { name, enabled: true, running: true },
    { deleteBeforeReplace: true },
  );
}

new truenas.IscsiPortal("k8s-iscsi", {
  comment: "k8s-iscsi",
  listens: [{ ip: site.nas.ip }],
});

new truenas.NetworkConfig("network", {
  hostname: "truenas",
  domain: "local",
  ipv4gateway: nasGateway,
  nameserver1: nasGateway,
  serviceAnnouncement: { mdns: true, netbios: true, wsd: true },
});

new truenas.SystemGeneral("general", {
  timezone: "America/New_York",
  kbdmap: "us",
  usageCollection: true,
});

new truenas.Mail("mail", {
  fromemail: `truenas@${site.domain}`,
  fromname: "TrueNAS",
  outgoingserver: "smtp.sendgrid.net",
  port: 587,
  security: "TLS",
  smtp: true,
  user: "apikey",
  pass: config.requireSecret("smtpPassword"),
});

new truenas.ScrubTask("tank-scrub", {
  pool: tank.id,
  threshold: 35,
  enabled: true,
  schedule: { minute: "00", hour: "00", dom: "*", month: "*", dow: "7" },
});

const backblaze = new truenas.CloudsyncCredentials("backblaze", {
  name: "Backblaze",
  providerConfig: pulumi.secret(
    pulumi.jsonStringify({
      type: "B2",
      account: config.requireSecret("b2AccountId"),
      key: config.requireSecret("b2ApplicationKey"),
    }),
  ),
});

new truenas.CloudsyncTask("backblaze-data", {
  description: "Backblaze B2 - /mnt/tank/data",
  path: data.mountpoint,
  credentials: backblaze.cloudsyncCredentialsId,
  direction: "PUSH",
  transferMode: "SYNC",
  attributes: JSON.stringify({
    bucket: "lab53-truenas-backup",
    folder: "/",
    fast_list: false,
    chunk_size: 96,
  }),
  schedule: { minute: "0", hour: "0", dom: "*", month: "*", dow: "*" },
  enabled: true,
  snapshot: false,
  transfers: 2,
  bwlimits: [
    { time: "06:00", bandwidth: 4194304 },
    { time: "23:30", bandwidth: 1048576 },
  ],
  includes: [
    "/backups/**",
    "/books/**",
    "/documents/**",
    "/forscore/**",
    "/master_reel/**",
    "/music/**",
    "/reaper/**",
    "/live/**",
    "/pictures/**",
    "/radicale/**",
    "/media/**",
  ],
  excludes: [
    "media/live/audio/",
    "media/downloads/",
    "media/movies/",
    "media/tv/",
    "media/music/",
  ],
});

const apiKey = (name: string) =>
  new truenas.ApiKey(name, { name, username: adminUser });

const clusterApiKey = apiKey("cluster");
const certAutomationApiKey = apiKey("cert-automation");
const omniApiKey = apiKey("omni");
const platformCsiApiKey = apiKey("platform-csi");
const internalCsiApiKey = apiKey("internal-csi");
const externalCsiApiKey = apiKey("external-csi");

export const aaronSmbPassword = pulumi.secret(aaronPassword.result);
export const clusterApiKeyValue = pulumi.secret(clusterApiKey.key);
export const certAutomationApiKeyValue = pulumi.secret(
  certAutomationApiKey.key,
);
export const omniApiKeyValue = pulumi.secret(omniApiKey.key);
export const platformCsiApiKeyValue = pulumi.secret(platformCsiApiKey.key);
export const internalCsiApiKeyValue = pulumi.secret(internalCsiApiKey.key);
export const externalCsiApiKeyValue = pulumi.secret(externalCsiApiKey.key);
export const dataMountpoint = data.mountpoint;
