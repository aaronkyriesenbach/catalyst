import * as aws from "@pulumi/aws";

export const agentBoundaryName = "catalyst-agent-boundary";

export function agentBoundaryArnFor(accountId: string): string {
  return `arn:aws:iam::${accountId}:policy/${agentBoundaryName}`;
}

export const agentBoundaryArn = aws
  .getCallerIdentityOutput()
  .accountId.apply(agentBoundaryArnFor);
