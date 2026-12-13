import type {
  IPodSecurityContext,
  ISecurityContext,
  IVolume,
  IVolumeMount,
} from "kubernetes-models/v1";

export const nonRootId = 1000;

export const podSecurityContext: IPodSecurityContext = {
  runAsNonRoot: true,
  runAsUser: nonRootId,
  runAsGroup: nonRootId,
  fsGroup: nonRootId,
  fsGroupChangePolicy: "OnRootMismatch",
  seccompProfile: { type: "RuntimeDefault" },
};

export function restrictedContainer(
  overrides?: Pick<ISecurityContext, "readOnlyRootFilesystem">,
): ISecurityContext {
  return {
    runAsNonRoot: true,
    runAsUser: nonRootId,
    runAsGroup: nonRootId,
    allowPrivilegeEscalation: false,
    capabilities: { drop: ["ALL"] },
    seccompProfile: { type: "RuntimeDefault" },
    ...overrides,
  };
}

export const tmpVolume: IVolume = { name: "tmp", emptyDir: {} };
export const tmpMount: IVolumeMount = { name: "tmp", mountPath: "/tmp" };
