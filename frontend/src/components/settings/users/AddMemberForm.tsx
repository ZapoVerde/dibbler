/**
 * @file frontend/src/components/settings/users/AddMemberForm.tsx
 * @stamp 2026-11-10
 * @architectural-role Pure Presentation — the Add a member fieldset
 * @description
 * The name/email/admin draft fields and the Add button, split out of UsersPanel.tsx along the form
 * seam. The draft values, their setters, whether the submit is in flight and the submit handler
 * all come from the panel; this file only draws them. It performs no IO and holds no state.
 *
 * @api-declaration
 *   AddMemberForm — props: newName, setNewName, newEmail, setNewEmail, newIsAdmin, setNewIsAdmin,
 *   adding, addMember. Renders the add-member fieldset.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import { Button, Input } from '../../../ui';

interface AddMemberFormProps {
  newName: string;
  setNewName: (value: string) => void;
  newEmail: string;
  setNewEmail: (value: string) => void;
  newIsAdmin: boolean;
  setNewIsAdmin: (value: boolean) => void;
  adding: boolean;
  addMember: () => void;
}

export function AddMemberForm({
  newName,
  setNewName,
  newEmail,
  setNewEmail,
  newIsAdmin,
  setNewIsAdmin,
  adding,
  addMember,
}: AddMemberFormProps) {
  return (
    <fieldset>
      <legend>Add a member</legend>
      <p className="status">
        The email must be the Google address they sign in with. Adding it here tells Dibbler who
        they are once Cloudflare lets them in — it does not grant access on its own. Cloudflare has
        to admit the address too (Sync to Cloudflare below, or the Zero Trust dashboard).
      </p>
      <label>
        Name
        <br />
        <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Alex" />
      </label>
      <br />
      <label>
        Gmail address
        <br />
        <Input
          type="email"
          value={newEmail}
          onChange={(e) => setNewEmail(e.target.value)}
          placeholder="alex@example.com"
        />
      </label>
      <br />
      <label>
        <input
          type="checkbox"
          checked={newIsAdmin}
          onChange={(e) => setNewIsAdmin(e.target.checked)}
        />{' '}
        Admin
      </label>
      <br />
      <Button onClick={addMember} disabled={adding || !newName.trim() || !newEmail.trim()}>
        {adding ? 'Adding…' : 'Add member'}
      </Button>
    </fieldset>
  );
}
