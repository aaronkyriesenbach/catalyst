import { ownedSecretWriter } from "@catalyst/infra/owned-secret";
import { clusterName } from "../common";

export const ownedSecret = ownedSecretWriter(clusterName);

export const peerOwnedSecret = (peer: string) => ownedSecretWriter(peer, peer);
