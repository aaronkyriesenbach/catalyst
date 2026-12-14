import type { IamRoleArn } from "@catalyst/k8s/external-secrets";
import { externalSecrets } from "@catalyst/shared-apps/external-secrets";

const platformEsoRoleArn: IamRoleArn =
  "arn:aws:iam::623332323319:role/platform-eso";

export default externalSecrets({
  auth: { kind: "irsa", roleArn: platformEsoRoleArn },
});
