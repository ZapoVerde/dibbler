/**
 * @file frontend/src/ui/index.ts
 * @stamp 2026-11-16
 * @architectural-role Pure Presentation — the barrel that names the shared UI primitives
 * @description
 * The shared styling layer — the single owner of every repeated visual recipe in the app.
 *
 * A view imports the primitives it needs and keeps only its own spacing/layout CSS. Changing how
 * the app looks (a colour, a radius, a hover, an on-state) should mean editing a file in this
 * folder, not the 19 view stylesheets it used to be spread across.
 *
 * See ui/README.md for the split of responsibility between a primitive and a view.
 *
 * @api-declaration
 * Re-exports every shared primitive and its props type: Button (ButtonProps, ButtonSize,
 * ButtonVariant), Input and Select, Chip (ChipProps), Icon (IconName), the layout primitives Page,
 * StickyForm, GroupHeading and GroupList, the text primitives SectionLabel, EmptyState, StatusText
 * and SourceDot, Badge (BadgeProps), Modal (ModalProps), TextareaSheet (the app-wide full-screen
 * editor mounted once by App), and from dialogs the DialogHost component, the confirmDialog and
 * promptDialog helpers, and the ConfirmOptions and PromptOptions types. From the toast layer it
 * re-exports ToastHost (mounted once by App), showToast and dismissToast, and the ToastTone,
 * ToastAction, ToastOptions and ToastRecord types.
 *
 * @contract
 *   assertions:
 *     purity:          pure re-export (the modules it names carry the behaviour)
 *     state_ownership: []
 *     external_io:     []
 */
export { default as Button } from './Button';
export type { ButtonProps, ButtonSize, ButtonVariant } from './Button';
export { Input, Select } from './Field';
export { default as Chip } from './Chip';
export type { ChipProps } from './Chip';
export { default as Icon } from './Icon';
export type { IconName } from './Icon';
export { Page, StickyForm, GroupHeading, GroupList } from './Layout';
export { SectionLabel, EmptyState, StatusText, SourceDot } from './Text';
export { Badge } from './Badge';
export type { BadgeProps } from './Badge';
export { Modal } from './Modal';
export type { ModalProps } from './Modal';
export { default as TextareaSheet } from './TextareaSheet';
export { DialogHost, confirmDialog, promptDialog } from './dialogs';
export type { ConfirmOptions, PromptOptions } from './dialogs';
export { ToastHost } from './Toast';
export { showToast, dismissToast } from './toastStore';
export type { ToastAction, ToastOptions, ToastRecord, ToastTone } from './toastStore';
