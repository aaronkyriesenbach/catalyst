import { truenasCsi } from "@catalyst/shared-apps/truenas-csi";

export default truenasCsi({ source: "chart", reclaimPolicy: "Retain" });
