// Moved from plugins/vision alongside verify-vision.mjs.

// Minimal in-memory stand-in for the two tables' INSERT/SELECT statements, so the verify script
// proves ingestPurchase's real SQL shapes (parameter order, column list, ON CONFLICT, the generated
// quantity) without a live Postgres. Deliberately literal: it documents what each statement is
// expected to look like, and fails loudly if the code starts issuing SQL it doesn't understand.

export function createFakePool() {
  const images = [];
  const lines = [];

  return {
    images,
    lines,

    // Mirrors vision_image_costs' CASE, so the verify script exercises the same formula the view
    // uses rather than a second implementation of it.
    unitCost(line) {
      if (line.amount == null || line.quantity == null || line.quantity === 0) return null;
      // Same order as vision_image_costs: no printed size means discrete items.
      if (line.size_value == null) return line.amount / line.quantity;
      if (line.size_unit === 'g') return (line.amount / line.quantity) * 100;
      if (line.size_unit === 'ml') return (line.amount / line.quantity) * 100;
      return line.amount / line.quantity;
    },

    async query(sql, params = []) {
      const s = sql.replace(/\s+/g, ' ').trim();

      if (s.startsWith('select image_id from vision_images where user_id')) {
        const [, sha] = params;
        return images.filter((p) => p.image_sha256 === sha).map((p) => ({ image_id: p.image_id }));
      }

      if (s.startsWith('select image_id, balance_status, computed_sum, difference from vision_images')) {
        const [id] = params;
        const p = images.find((x) => x.image_id === id);
        return p
          ? [{
              image_id: p.image_id,
              balance_status: p.balance_status,
              computed_sum: String(p.computed_sum),
              difference: p.difference === null ? null : String(p.difference),
            }]
          : [];
      }

      if (s.startsWith('insert into vision_images')) {
        const [
          user_id, image_sha256, source_ref, image_type, primary_content, description,
          description_detailed, transcription,
          doc_type, merchant, merchant_category, purchased_at,
          currency, printed_subtotal, printed_total, computed_sum, balance_status, tax_summary,
          uncertain_fields, raw_json,
        ] = params;
        const image_id = `image-${images.length + 1}`;
        images.push({
          image_id, user_id, image_sha256, source_ref, image_type, primary_content, description,
          description_detailed, transcription, doc_type, merchant, merchant_category,
          purchased_at, currency, printed_subtotal, printed_total, computed_sum, balance_status,
          tax_summary, uncertain_fields, raw_json,
          difference: printed_total == null ? null : printed_total - computed_sum,
        });
        return [{ image_id }];
      }

      if (s.startsWith('insert into vision_image_lines')) {
        const [
          image_id, user_id, line_no, code, line_text, description,
          pack_qty, size_value, size_unit, amount, tax_code,
        ] = params;
        const existing = lines.findIndex((l) => l.image_id === image_id && l.line_no === line_no);
        const row = {
          image_id, user_id, line_no, code, line_text, description,
          pack_qty, size_value, size_unit, amount, tax_code,
          quantity: size_value == null ? pack_qty : pack_qty * size_value,
        };
        if (existing >= 0) lines[existing] = row;
        else lines.push(row);
        return [];
      }

      throw new Error(`fake pool: unrecognised statement: ${s.slice(0, 120)}`);
    },
  };
}
