/**
 * @file frontend/src/views/vision/DetailPanel.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the selected image's facts, flag, and line table
 * @description
 * Draws the detail view below the feed: the descriptions, the printed/lines/difference facts, the
 * does-not-balance flag, and the OCR line table. It receives the selected image and its loaded
 * lines; it fetches nothing and owns no state. The JSX is the view's original detail section moved
 * here unchanged.
 *
 * @api-declaration
 * DetailPanel — props are the selected image summary and the line items loaded for it.
 * @contract
 *   assertions:
 *     purity:          pure (props in, JSX out)
 *     state_ownership: []
 *     external_io:     []
 */

import type { VisionImageSummary, VisionLine } from '../../api/types';
import { TYPE_LABEL, money, cents, formatWhen } from '../visionFormat';

interface DetailPanelProps {
  selected: VisionImageSummary;
  lines: VisionLine[];
}

export default function DetailPanel({ selected, lines }: DetailPanelProps) {
  return (
    <section className="vision-detail">
      <div className="vision-detail-head">
        <h2>{selected.merchant ?? TYPE_LABEL[selected.imageType ?? 'scene']}</h2>
        <span className="vision-hint">{formatWhen(selected.createdAt)}</span>
      </div>

      {selected.description && <p className="vision-description">{selected.description}</p>}
      {selected.descriptionDetailed && (
        <p className="vision-description detailed">{selected.descriptionDetailed}</p>
      )}

      <div className="vision-facts">
        <div>
          <span>Printed</span>
          <strong>{money(selected.printedTotal, selected.currency)}</strong>
        </div>
        <div>
          <span>Lines sum</span>
          <strong>{money(selected.computedSum, selected.currency)}</strong>
        </div>
        <div>
          <span>Difference</span>
          <strong className={selected.balanceStatus === 'flagged' ? 'warn' : ''}>
            {money(selected.difference, selected.currency)}
          </strong>
        </div>
        <div>
          <span>Cost</span>
          <strong>{cents(selected.costUsd)}</strong>
        </div>
        <div>
          <span>Tokens</span>
          <strong>
            {selected.promptTokens === null && selected.completionTokens === null
              ? '—'
              : `${selected.promptTokens ?? '—'} in / ${selected.completionTokens ?? '—'} out`}
          </strong>
        </div>
        <div>
          <span>Model</span>
          <strong>{selected.modelId ?? '—'}</strong>
        </div>
      </div>

      {selected.balanceStatus === 'flagged' && (
        <div className="vision-flag">
          This receipt does not balance against its own printed total. It is stored as read — the
          line table below is what to check, using the item code to find the row.
        </div>
      )}

      {lines.length > 0 ? (
        <table className="vision-lines">
          <thead>
            <tr>
              <th>#</th>
              <th>Code</th>
              <th>Item</th>
              <th>Pack</th>
              <th>Size</th>
              <th>Amount</th>
              <th>Unit</th>
              <th>Tax</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => (
              <tr key={line.lineNo}>
                <td>{line.lineNo}</td>
                <td className="mono">{line.code ?? '—'}</td>
                <td>
                  <span className="vision-line-desc">{line.description ?? line.lineText}</span>
                  {line.lineText && line.description && (
                    <span className="vision-line-raw">{line.lineText}</span>
                  )}
                </td>
                <td>{line.packQty}x</td>
                <td>{line.sizeValue === null ? '—' : `${line.sizeValue}${line.sizeUnit === 'each' ? '' : line.sizeUnit}`}</td>
                <td>{money(line.amount)}</td>
                <td>
                  {line.unitCost === null
                    ? '—'
                    : line.unitBasis === 'per_item'
                      ? `${money(line.unitCost)}/ea`
                      : `${money(line.unitCost)}/${line.unitBasis.replace('per_', '')}`}
                </td>
                <td>{line.taxCode ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="vision-empty">
          {selected.imageType === 'receipt'
            ? 'No line items were read from this receipt.'
            : 'No line items — this image is not a receipt.'}
        </div>
      )}
    </section>
  );
}
