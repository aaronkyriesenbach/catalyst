# Proxmox bootstrap

Pulumi cannot install or cluster Proxmox VE, and it needs a credential to start. Do this once on the new cluster, then everything else is `infra/proxmox`.

## 1. Install and cluster

1. Install the latest PVE on each node with the management address from `site.proxmox.nodes` (`site.ts`), on the VLAN named `lab-mgmt` (tag and subnet from `site.network.vlans`).
2. Create the cluster (`pvecm create` on the first node, `pvecm add` on the others).
3. Make `vmbr0` VLAN-aware on every node and give the host its management address in `lab-mgmt` on a tagged `vmbr0.10`, then trunk the VLANs to the switch ports. The provider cannot manage host network files. Do not use a non-VLAN-aware bridge: the SDN zone on `vmbr0` would create its own `vmbr0.<tag>` interfaces and collide with the host address.

   ```text
   iface vmbr0 inet static
   	...
   	bridge-vlan-aware yes
   	bridge-vids 2-4094

   auto vmbr0.10
   iface vmbr0.10 inet static
   	address <node address in lab-mgmt>/24
   	post-up ip rule add from <address>/32 table 10 priority 100
   	post-up ip route add 10.53.10.0/24 dev vmbr0.10 src <address> table 10
   	post-up ip route add default via 10.53.10.1 dev vmbr0.10 table 10
   	pre-down ip route del default via 10.53.10.1 dev vmbr0.10 table 10
   	pre-down ip route del 10.53.10.0/24 dev vmbr0.10 src <address> table 10
   	pre-down ip rule del from <address>/32 table 10 priority 100
   ```

   The source rules matter when the host keeps another default route (the old Lab address): without them, replies to `lab-mgmt` clients leave through the wrong gateway and are dropped. The connected route in table 10 keeps node-to-node traffic on the VLAN instead of hairpinning through the gateway. Apply with `ifreload -a`, and arm a timed rollback first when you are connected over the same bridge.

## 2. Credentials

On any node, as root:

```sh
sh pve-bootstrap.sh
```

It creates the `pulumi@pve` user with a role that covers everything `infra/proxmox` manages and prints the API token once. Apt sources are Pulumi's job: on every node it adds the no-subscription repo if missing and enables it, and disables the enterprise and Ceph enterprise repos, so a stock install needs nothing by hand. Run the script once per cluster.

```sh
cd infra/proxmox
mise x pulumi@3.274.1 -- pulumi stack init prod
mise x pulumi@3.274.1 -- pulumi config set --secret apiToken 'pulumi@pve!automation=<secret>'
```

Pulumi also needs SSH to the nodes for snippets and disk import: load a key that can log in as `lab-proxmox:sshUser` into your agent (`ssh-add`).

## 3. Firewall

`lab-proxmox:enableFirewall` stays `false` for the first apply. Turn it on only once the admin address in `site.network.adminNetworks` reaches `:8006` and `:22`, because a wrong rule locks the datacenter out of its own API.
