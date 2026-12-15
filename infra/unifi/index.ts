import * as unifi from "@pulumiverse/unifi";
import { createHash } from "node:crypto";
import { dhcpRangeOf, vlansOf } from "@catalyst/core/network";
import { site } from "@catalyst/site";
import { policyRules, type PolicyRule, type ZoneRef } from "./policies";

const vlans = vlansOf(site.network.vlans);

const networks = vlans.map(
  (vlan) =>
    new unifi.Network(vlan.name, {
      name: vlan.name,
      purpose: "corporate",
      vlanId: vlan.id,
      subnet: `${vlan.gateway}/24`,
      dhcpEnabled: true,
      multicastDns: true,
      ...(({ start, stop }) => ({ dhcpStart: start, dhcpStop: stop }))(
        dhcpRangeOf(vlan.id),
      ),
    }),
);

const labZones = new Map(
  vlans.map((vlan, index) => {
    const network = networks[index];

    if (network === undefined) {
      throw new Error(`no network for VLAN ${vlan.name}`);
    }

    return [
      vlan.name,
      new unifi.firewall.Zone(vlan.name, {
        name: vlan.name,
        networks: [network.id],
      }),
    ] as const;
  }),
);

const builtInZoneId = (name: "Internal" | "External") =>
  unifi.firewall.getZoneOutput({ name }).id;

function zoneId(ref: ZoneRef) {
  if (ref === "internal") {
    return builtInZoneId("Internal");
  }

  if (ref === "external") {
    return builtInZoneId("External");
  }

  const zone = labZones.get(ref);

  if (zone === undefined) {
    throw new Error(`policy references VLAN zone ${ref}, which site.ts lacks`);
  }

  return zone.id;
}

const created: {
  readonly rule: PolicyRule;
  readonly policy: unifi.firewall.ZonePolicy;
}[] = [];
const ordered = [
  ...policyRules.filter((rule) => rule.defaultDeny !== true),
  ...policyRules.filter((rule) => rule.defaultDeny === true),
];

for (const rule of ordered) {
  const action = rule.action ?? "ALLOW";
  const siblings =
    rule.defaultDeny === true
      ? created.filter(
          ({ rule: other }) => other.from === rule.from && other.to === rule.to,
        )
      : [];
  const allowSetHash = createHash("sha1")
    .update(
      siblings
        .map(({ rule: other }) => other.name)
        .sort()
        .join(","),
    )
    .digest("hex")
    .slice(0, 12);

  const policy = new unifi.firewall.ZonePolicy(
    rule.name,
    {
      name: rule.name,
      action,
      protocol: rule.protocol,
      description:
        rule.defaultDeny === true
          ? `evaluated after its allow rules; allow set ${allowSetHash}`
          : undefined,
      autoAllowReturnTraffic: action === "ALLOW" && rule.to !== "external",
      source: {
        zoneId: zoneId(rule.from),
        ips: rule.fromIps?.slice(),
        clientMacs: rule.fromMacs?.slice(),
      },
      destination: {
        zoneId: zoneId(rule.to),
        ips: rule.toIps?.slice(),
        webDomains: rule.toDomains?.slice(),
        port: rule.port,
      },
    },
    {
      ...(rule.importId === undefined ? {} : { import: rule.importId }),
      ...(rule.defaultDeny === true
        ? {
            dependsOn: siblings.map(({ policy: sibling }) => sibling),
            replaceOnChanges: ["description"],
            deleteBeforeReplace: true,
          }
        : {}),
    },
  );

  created.push({ rule, policy });
}

export const networkIds = Object.fromEntries(
  vlans.map((vlan, index) => [vlan.name, networks[index]?.id]),
);
