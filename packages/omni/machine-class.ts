import { site } from "@catalyst/site";
import { sdnVnetId, storageIds } from "@catalyst/infra/proxmox-names";
import { stringify } from "yaml";
import type { OmniMachineClass } from "./types";

export function machineClassResource(machineClass: OmniMachineClass): string {
  const vlan = site.network.vlans[machineClass.vlan];

  const providerData = stringify({
    cores: machineClass.cores,
    sockets: 1,
    memory: machineClass.memoryMb,
    disk_size: machineClass.diskGb,
    storage_selector: `name == "${storageIds.vmDisks}"`,
    network_bridge: sdnVnetId(vlan.name),
    vlan: 0,
    network_firewall: false,
    cpu_type: "host",
    disk_ssd: true,
    disk_discard: true,
    disk_iothread: true,
    placement_strategy: "round-robin",
  });

  return stringify({
    metadata: {
      namespace: "default",
      type: "MachineClasses.omni.sidero.dev",
      id: machineClass.name,
    },
    spec: {
      autoprovision: { providerid: "proxmox", providerdata: providerData },
    },
  });
}
