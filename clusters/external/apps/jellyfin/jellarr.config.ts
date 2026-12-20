import { stringify } from "yaml";
import { appUrl } from "@catalyst/platform/hostnames";
import { oidcIssuer } from "@catalyst/platform/auth";
import { jellyfinName, jellyfinUrl } from "./common";

const ssoProvider = "authentik";

function ssoConfiguration(oidSecret: string) {
  return {
    OidConfigs: {
      [ssoProvider]: {
        OidEndpoint: oidcIssuer(jellyfinName).replace(/\/$/, ""),
        OidClientId: jellyfinName,
        OidSecret: oidSecret,
        Enabled: true,
        EnableAuthorization: true,
        EnableAllFolders: true,
        AdminRoles: ["admin"],
        Roles: [jellyfinName],
        RoleClaim: "groups",
        OidScopes: ["groups"],
        SchemeOverride: "https",
        NewPath: true,
        AvatarUrlFormat: "@{picture}",
      },
    },
  };
}

function buildConfig(oidSecret: string) {
  return {
    version: 1,
    base_url: jellyfinUrl,
    system: {
      enableMetrics: false,
      pluginRepositories: [
        {
          name: "Jellyfin Stable",
          url: "https://repo.jellyfin.org/files/plugin/manifest.json",
          enabled: true,
        },
        {
          name: "K0lin-SSO",
          url: "https://raw.githubusercontent.com/k0lin/jellyfin-plugin-sso/manifest-release/manifest.json",
          enabled: true,
        },
      ],
      trickplayOptions: {
        enableHwAcceleration: false,
        enableHwEncoding: false,
      },
    },
    encoding: {
      enableHardwareEncoding: true,
      hardwareAccelerationType: "none",
      hardwareDecodingCodecs: ["h264", "vc1"],
      enableDecodingColorDepth10Hevc: true,
      enableDecodingColorDepth10Vp9: true,
      enableDecodingColorDepth10HevcRext: false,
      enableDecodingColorDepth12HevcRext: false,
      allowHevcEncoding: false,
      allowAv1Encoding: false,
    },
    library: {
      virtualFolders: [
        {
          name: "Movies",
          collectionType: "movies",
          libraryOptions: { pathInfos: [{ path: "/movies" }] },
        },
        {
          name: "Shows",
          collectionType: "tvshows",
          libraryOptions: { pathInfos: [{ path: "/tv" }] },
        },
        {
          name: "Live",
          collectionType: "musicvideos",
          libraryOptions: { pathInfos: [{ path: "/live" }] },
        },
      ],
    },
    branding: {
      loginDisclaimer: `<form action="${appUrl(jellyfinName, { externallyAccessible: true })}/sso/OID/start/${ssoProvider}">
  <button class="raised block emby-button button-submit">
    Sign in with SSO
  </button>
</form>`,
      customCss: `a.raised.emby-button {
  padding: 0.9em 1em;
  color: inherit !important;
}

.disclaimerContainer {
  display: block;
}`,
      splashscreenEnabled: false,
    },
    plugins: [{ name: "SSO-Auth", configuration: ssoConfiguration(oidSecret) }],
  };
}

export function buildJellarrYaml(oidSecret: string): string {
  return stringify(buildConfig(oidSecret), { lineWidth: 0 });
}
