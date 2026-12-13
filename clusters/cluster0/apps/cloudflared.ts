import { cloudflared } from "@catalyst/shared-apps/cloudflared";

export default cloudflared({
  origin: "https://traefik.traefik.svc.cluster.local:443",
});
