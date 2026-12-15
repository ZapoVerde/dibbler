/**
 * @file plugins/recipes/ui/RatingStars.tsx
 * @stamp 2026-11-30
 * @architectural-role Pure Presentation — the five-star score control, interactive or read-only
 * @description
 * One recipe's rating, drawn as five stars. The same component serves three places that must agree:
 * the board's cards, the recipe page's header, and the meal plan's rows (read-only there — a planned
 * meal is a statement about a day, not a place to score a recipe). `ratingLabel` lives in
 * recipeFormat.ts so the Node check can test it; this file is the drawing.
 *
 * Two things are deliberate. **Half stars do not exist**: the stored value is an integer 1-5, and a
 * control that hinted at halves would be offering a precision the data cannot hold. **Zero is not a
 * score**: tapping the star you already have clears the rating, which is the only gesture needed for
 * "forget this, I have not decided" — and it is why the read-only form draws hollow stars rather
 * than a "0" or a dash.
 *
 * As a control it is five buttons rather than one slider: a slider cannot be operated precisely on a
 * phone, and "set it to 4" is the whole interaction. As a display it is a single element with an
 * accessible label, so a screen reader hears "4 out of 5 stars" once rather than five dead stars.
 *
 * @api-declaration
 *   RatingStars — props: value (1-5 or null), onChange (omit for read-only), size?, className?.
 *     Read-only when `onChange` is absent, which is the only difference — the drawing is identical,
 *     so a card and the page it opens cannot show different scores for the same recipe.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */

import { ratingLabel } from './recipeFormat';
import './RatingStars.css';

interface RatingStarsProps {
  /** 1-5, or null when the recipe has not been rated. */
  value: number | null;
  /** Called with the new score, or null when the current score is tapped again. Omit to render a
   *  read-only display. */
  onChange?: (next: number | null) => void;
  /** Rem size of each star. Defaults to the row size; the recipe page passes one larger. */
  size?: number;
  className?: string;
}

export default function RatingStars({ value, onChange, size = 1.05, className }: RatingStarsProps) {
  const classes = ['rating-stars'];
  if (onChange) classes.push('rating-stars--input');
  if (className) classes.push(className);

  if (!onChange) {
    return (
      <span className={classes.join(' ')} role="img" aria-label={ratingLabel(value)} title={ratingLabel(value)} style={{ fontSize: `${size}rem` }}>
        {[1, 2, 3, 4, 5].map((n) => (
          <span key={n} className={`rating-star${value !== null && n <= value ? ' is-on' : ''}`} aria-hidden="true">
            {value !== null && n <= value ? '★' : '☆'}
          </span>
        ))}
      </span>
    );
  }

  return (
    <span className={classes.join(' ')} role="group" aria-label="Rate this recipe" style={{ fontSize: `${size}rem` }}>
      {[1, 2, 3, 4, 5].map((n) => {
        const on = value !== null && n <= value;
        return (
          <button
            key={n}
            type="button"
            className={`rating-star${on ? ' is-on' : ''}`}
            // Tapping the score it already has clears it — the only way to say "not decided" again
            // without a second control.
            aria-label={value === n ? `Clear the ${n} star rating` : `Rate ${n} ${n === 1 ? 'star' : 'stars'}`}
            aria-pressed={on}
            title={value === n ? 'Clear rating' : `Rate ${n} / 5`}
            onClick={() => onChange(value === n ? null : n)}
          >
            {on ? '★' : '☆'}
          </button>
        );
      })}
    </span>
  );
}
