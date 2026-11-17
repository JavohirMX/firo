/**
 * Companion export for Miro boards. Serializes the active board directly via
 * the Web SDK's native `miro.board.get()` and copies the JSON to clipboard.
 * Using native `JSON.stringify(await miro.board.get())` invokes each item's
 * `.toJSON()` serializer cleanly, avoiding circular reference errors and
 * copying in milliseconds.
 */
export const MIRO_COMPANION_EXPORT_SCRIPT = `copy(JSON.stringify(await miro.board.get()));`;

/**
 * Optional standalone export script that fetches and hashes media files
 * directly in the browser console for exports when no .rtb archive is available.
 * Uses item.toJSON() to preserve all properties and logs progress.
 */
export const MIRO_COMPANION_EXPORT_WITH_MEDIA_SCRIPT = `(async () => {
  const items = await miro.board.get();
  const exported = [];
  let processed = 0;
  for (const item of items) {
    const record = typeof item.toJSON === "function" ? item.toJSON() : { ...item };
    if ((item.type === "image" || item.type === "document") && typeof item.getFile === "function") {
      try {
        const file = await item.getFile();
        if (file && typeof file.arrayBuffer === "function") {
          const bytes = await file.arrayBuffer();
          record.mediaSha256 = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
            .map(v => v.toString(16).padStart(2, "0")).join("");
        }
      } catch (err) {
        console.warn("Media could not be read for item:", item.id, err);
      }
    }
    exported.push(record);
    processed++;
    if (processed % 50 === 0) {
      console.log(\`[Firo Export] \${processed}/\${items.length} items processed...\`);
    }
  }
  copy(JSON.stringify(exported));
  console.log(\`[Firo Export] Complete! \${exported.length} items copied to clipboard.\`);
})();`;
