import type {
  IContainer,
  IPodSecurityContext,
  IPodSpec,
  ISecurityContext,
  IVolume,
  IVolumeMount,
} from "kubernetes-models/v1";
import type { ResourceLike } from "@catalyst/core/types";
import { isRecord } from "@catalyst/core/yaml";

export const nonRootId = 1000;

export const podSecurityContext: IPodSecurityContext = {
  runAsNonRoot: true,
  runAsUser: nonRootId,
  runAsGroup: nonRootId,
  fsGroup: nonRootId,
  fsGroupChangePolicy: "OnRootMismatch",
  seccompProfile: { type: "RuntimeDefault" },
};

export function hardenedContainerSecurity(): ISecurityContext {
  return {
    allowPrivilegeEscalation: false,
    capabilities: { drop: ["ALL"] },
    seccompProfile: { type: "RuntimeDefault" },
  };
}

export function userSwitchingEntrypoint(): ISecurityContext {
  return {
    capabilities: {
      drop: ["ALL"],
      add: ["CHOWN", "DAC_OVERRIDE", "FOWNER", "SETGID", "SETUID"],
    },
  };
}

export function restrictedContainer(
  overrides?: Pick<ISecurityContext, "readOnlyRootFilesystem">,
): ISecurityContext {
  return {
    runAsNonRoot: true,
    runAsUser: nonRootId,
    runAsGroup: nonRootId,
    ...hardenedContainerSecurity(),
    ...overrides,
  };
}

type PodTemplateHolder = { template?: { spec?: IPodSpec } };

type Document = Record<string, unknown>;

type Workload =
  | (Document & { kind: "Pod"; spec?: IPodSpec })
  | (Document & {
      kind: "CronJob";
      spec?: { jobTemplate?: { spec?: PodTemplateHolder } };
    })
  | (Document & { kind: PodTemplateKind; spec?: PodTemplateHolder });

const podTemplateKinds = [
  "Deployment",
  "StatefulSet",
  "DaemonSet",
  "ReplicaSet",
  "Job",
] as const;

type PodTemplateKind = (typeof podTemplateKinds)[number];

function isWorkload(value: Document): value is Workload {
  return (
    value.kind === "Pod" ||
    value.kind === "CronJob" ||
    podTemplateKinds.some((kind) => kind === value.kind)
  );
}

function hardenContainer(container: IContainer): IContainer {
  return {
    ...container,
    securityContext: {
      ...hardenedContainerSecurity(),
      ...container.securityContext,
    },
  };
}

function hardenPodSpec(spec: IPodSpec): IPodSpec {
  const hardened: IPodSpec = { ...spec };

  if (spec.initContainers) {
    hardened.initContainers = spec.initContainers.map(hardenContainer);
  }

  hardened.containers = spec.containers.map(hardenContainer);

  return hardened;
}

function hardenHolder<T extends PodTemplateHolder>(holder: T): T {
  const podSpec = holder.template?.spec;

  return podSpec
    ? {
        ...holder,
        template: { ...holder.template, spec: hardenPodSpec(podSpec) },
      }
    : holder;
}

function hardenDocument(doc: Workload): Workload {
  switch (doc.kind) {
    case "Pod":
      return doc.spec ? { ...doc, spec: hardenPodSpec(doc.spec) } : doc;
    case "CronJob": {
      const jobTemplate = doc.spec?.jobTemplate;

      return jobTemplate?.spec
        ? {
            ...doc,
            spec: {
              ...doc.spec,
              jobTemplate: {
                ...jobTemplate,
                spec: hardenHolder(jobTemplate.spec),
              },
            },
          }
        : doc;
    }
    default:
      return doc.spec ? { ...doc, spec: hardenHolder(doc.spec) } : doc;
  }
}

export function hardenWorkload(resource: ResourceLike): ResourceLike {
  const plain: unknown = JSON.parse(JSON.stringify(resource));

  return isRecord(plain) && isWorkload(plain)
    ? hardenDocument(plain)
    : resource;
}

export const tmpVolume: IVolume = { name: "tmp", emptyDir: {} };
export const tmpMount: IVolumeMount = { name: "tmp", mountPath: "/tmp" };
