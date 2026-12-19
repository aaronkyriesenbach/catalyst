import * as cloudflare from "@pulumi/cloudflare";
import { site } from "@catalyst/site";

new cloudflare.BotManagement("bot-management", {
  zoneId: site.cloudflareZoneId,
  fightMode: true,
  enableJs: true,
  crawlerProtection: "enabled",
  aiBotsProtection: "disabled",
  contentBotsProtection: "disabled",
  aiTraining: "block",
  aisearch: "block",
  aiUser: "block",
  aiAgents: {
    anthropicAgent: "block",
    googleAgent: "block",
    instinct: "block",
    muse: "block",
    openaiAgent: "block",
  },
  isRobotsTxtManaged: false,
  botPreferenceSyncEnabled: true,
  cfRobotsVariant: "policy_only",
  aiBotsMigrationOptOut: false,
});
