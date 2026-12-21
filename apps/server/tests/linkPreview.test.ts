import { describe, expect, it } from "vitest";

import {
  extractOpenGraphMetadata,
  isPrivateOrReservedIp,
  validateSafePublicUrl,
} from "../src/http/linkPreview.js";

describe("link preview SSRF guard and metadata parser", () => {
  it("blocks private, loopback, link-local, and metadata IP addresses", () => {
    expect(isPrivateOrReservedIp("127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("10.0.0.5")).toBe(true);
    expect(isPrivateOrReservedIp("172.16.4.1")).toBe(true);
    expect(isPrivateOrReservedIp("192.168.1.10")).toBe(true);
    expect(isPrivateOrReservedIp("169.254.169.254")).toBe(true);
    expect(isPrivateOrReservedIp("::1")).toBe(true);
    expect(isPrivateOrReservedIp("fe80::1")).toBe(true);
    expect(isPrivateOrReservedIp("::ffff:127.0.0.1")).toBe(true);

    expect(isPrivateOrReservedIp("93.184.216.34")).toBe(false);
    expect(isPrivateOrReservedIp("8.8.8.8")).toBe(false);
  });

  it("rejects non-HTTP(S) and localhost URLs", async () => {
    expect(await validateSafePublicUrl("file:///etc/passwd")).toBeNull();
    // eslint-disable-next-line no-script-url
    expect(await validateSafePublicUrl("javascript:alert(1)")).toBeNull();
    expect(await validateSafePublicUrl("http://localhost:8080/")).toBeNull();
    expect(await validateSafePublicUrl("http://127.0.0.1/secret")).toBeNull();
    expect(
      await validateSafePublicUrl("http://169.254.169.254/latest"),
    ).toBeNull();
  });

  it("extracts OpenGraph title, description, image, and favicon with entity decoding", () => {
    const html = `
      <html>
        <head>
          <title>Fallback Title</title>
          <meta property="og:title" content="Google Scholar &amp; Papers" />
          <meta name="description" content="Search scholarly literature &quot;fast&quot;." />
          <meta property="og:image" content="/assets/preview.png" />
          <link rel="icon" href="/fav.png" />
        </head>
      </html>
    `;
    const meta = extractOpenGraphMetadata(
      html,
      new URL("https://scholar.google.com/citations?user=1"),
    );
    expect(meta.hostname).toBe("scholar.google.com");
    expect(meta.title).toBe("Google Scholar & Papers");
    expect(meta.description).toBe('Search scholarly literature "fast".');
    expect(meta.previewImageUrl).toBe(
      "https://scholar.google.com/assets/preview.png",
    );
    expect(meta.faviconUrl).toBe("https://scholar.google.com/fav.png");
  });
});
