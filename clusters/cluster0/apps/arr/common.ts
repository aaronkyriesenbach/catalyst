import type { IVolume, IVolumeMount } from "kubernetes-models/v1";
import { cluster } from "@catalyst/core/cluster";
import { buildNasPersistentVolumePair } from "@catalyst/k8s/storage";
import { site } from "@catalyst/site";

export {
  nonRootId,
  podSecurityContext,
  restrictedContainer,
  tmpMount,
  tmpVolume,
} from "@catalyst/k8s/security";

export const arrNamespace = "arr";

export const sabnzbdApiKeySecret = { name: "sabnzbd-api-key", key: "api-key" };

export const timezone = site.timezone;
export const podCidr = cluster.network.podCidr;

// Every app mounts the same export at the same path, so a hardlink or atomic move between
// downloads and a library never crosses a mount point and paths agree between apps.
export const mediaMountPath = "/data";
export const mediaNfsPath = "/mnt/tank/data/media";
export const mediaPaths = {
  movies: `${mediaMountPath}/movies`,
  tv: `${mediaMountPath}/tv`,
  music: `${mediaMountPath}/music`,
  torrents: `${mediaMountPath}/downloads/torrents`,
  torrentsIncomplete: `${mediaMountPath}/downloads/torrents/incomplete`,
  usenetComplete: `${mediaMountPath}/downloads/usenet/complete`,
  usenetIncomplete: `${mediaMountPath}/downloads/usenet/incomplete`,
} as const;

export const mediaMount: IVolumeMount = {
  name: "media",
  mountPath: mediaMountPath,
};

export const mediaClaim = `${arrNamespace}-media`;

export function mediaVolume(claimName: string): IVolume {
  return { name: "media", persistentVolumeClaim: { claimName } };
}

export function buildMediaVolume() {
  return buildNasPersistentVolumePair({
    name: mediaClaim,
    storage: "1Ti",
    nfsPath: mediaNfsPath,
  });
}
