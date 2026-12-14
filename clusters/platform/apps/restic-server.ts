import { resticServer } from "@catalyst/shared-apps/restic-server";

export default resticServer({
  repositoryPath: "backups/volsync-platform",
  createRepositoryPath: true,
});
