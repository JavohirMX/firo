import { describe, expect, it } from "vitest";

import {
  extractMiroBoardId,
  isAllowedMiroImageUrl,
} from "../src/miro/client.js";
import {
  decryptToken,
  encryptToken,
  generateOAuthState,
  verifyOAuthState,
} from "../src/miro/tokenCrypto.js";
import { isMiroOAuthConfigured, loadConfig } from "../src/config.js";

describe("Miro OAuth helpers", () => {
  it("encrypts and decrypts tokens with AES-256-GCM and rejects tampering", () => {
    const secret = "test-secret-key-for-unit-tests-only";
    const encrypted = encryptToken("miro-access-token-12345", secret);
    expect(encrypted).not.toContain("miro-access-token-12345");
    expect(decryptToken(encrypted, secret)).toBe("miro-access-token-12345");

    // Wrong key fails cleanly
    expect(decryptToken(encrypted, "wrong-secret")).toBeNull();

    // Tampered ciphertext fails authentication tag check
    const parts = encrypted.split(".");
    parts[2] = parts[2].slice(0, -1) + (parts[2].endsWith("A") ? "B" : "A");
    expect(decryptToken(parts.join("."), secret)).toBeNull();
  });

  it("verifies OAuth CSRF state safely", () => {
    const state = generateOAuthState();
    expect(verifyOAuthState(state, state)).toBe(true);
    expect(verifyOAuthState(state, `${state}x`)).toBe(false);
    expect(verifyOAuthState(state, null)).toBe(false);
    expect(verifyOAuthState(null, state)).toBe(false);
  });

  it("extracts Miro board IDs from full URLs and raw IDs", () => {
    expect(extractMiroBoardId("https://miro.com/app/board/uXjVO123abc=/")).toBe(
      "uXjVO123abc=",
    );
    expect(
      extractMiroBoardId(
        "https://miro.com/app/board/uXjVO123abc=/?moveToWidget=1",
      ),
    ).toBe("uXjVO123abc=");
    expect(extractMiroBoardId("uXjVO123abc=")).toBe("uXjVO123abc=");
    expect(extractMiroBoardId("")).toBeNull();
    expect(
      extractMiroBoardId("https://evil.example.com/not-a-board"),
    ).toBeNull();
  });

  it("allows only documented Miro HTTPS image hosts (SSRF guard)", () => {
    expect(
      isAllowedMiroImageUrl("https://api.miro.com/v2/boards/abc/images/1"),
    ).toBe(true);
    expect(isAllowedMiroImageUrl("https://mirostatic.com/preview.png")).toBe(
      true,
    );
    expect(
      isAllowedMiroImageUrl("https://s3.amazonaws.com/miro-bucket/img.png"),
    ).toBe(true);

    expect(isAllowedMiroImageUrl("http://api.miro.com/insecure.png")).toBe(
      false,
    );
    expect(
      isAllowedMiroImageUrl("https://169.254.169.254/latest/meta-data"),
    ).toBe(false);
    expect(isAllowedMiroImageUrl("https://localhost:8080/internal")).toBe(
      false,
    );
    expect(isAllowedMiroImageUrl("https://evil.example.com/img.png")).toBe(
      false,
    );
  });

  it("reports isMiroOAuthConfigured accurately", () => {
    const off = loadConfig({
      miroClientId: undefined,
      miroClientSecret: undefined,
      miroRedirectUri: undefined,
    });
    expect(isMiroOAuthConfigured(off)).toBe(false);

    const on = loadConfig({
      miroClientId: "cid",
      miroClientSecret: "csecret",
      miroRedirectUri: "http://localhost:8080/api/miro/auth/callback",
    });
    expect(isMiroOAuthConfigured(on)).toBe(true);
  });
});
