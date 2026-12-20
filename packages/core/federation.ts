export type PushIdentityInput = {
  readonly source: string;
  readonly target: string;
  readonly namespace: string;
};

export type PushIdentity = {
  readonly audience: string;
  readonly serviceAccount: string;
  readonly namespace: string;
  readonly subject: string;
  readonly usernamePrefix: string;
  readonly username: string;
};

export function pushIdentity(input: PushIdentityInput): PushIdentity {
  const serviceAccount = `eso-push-${input.target}`;
  const subject = `system:serviceaccount:${input.namespace}:${serviceAccount}`;
  const usernamePrefix = `${input.source}:`;

  return {
    audience: `catalyst-push-${input.target}`,
    serviceAccount,
    namespace: input.namespace,
    subject,
    usernamePrefix,
    username: `${usernamePrefix}${subject}`,
  };
}
