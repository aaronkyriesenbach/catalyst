import {
  ownedParameterWriter,
  ownedSecretWriter,
} from "@catalyst/infra/owned-secret";
import { clusterName } from "../common";

export const ownedSecret = ownedSecretWriter(clusterName);
export const ownedParameter = ownedParameterWriter(clusterName);
