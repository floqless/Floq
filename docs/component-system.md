# Component and material system

## References

- [Apple Design Resources](https://developer.apple.com/design/resources/) and [Materials](https://developer.apple.com/design/human-interface-guidelines/materials): use materials to express hierarchy, keep foreground information legible, distinguish native window material from content surfaces, and avoid layering expressive effects everywhere.
- [ascii-reveal](https://github.com/quanhoangindex/ascii-reveal): real ASCII placeholders and short content reveals.

## Shared owners

| Layer | Canonical owner | Treatment |
| --- | --- | --- |
| Workspace | `.workspace-surface`, `src/index.css` | The work sheet: one flat plane seated in the frame, with a hairline and one 12 px corner. |
| Navigation and chrome | Shared Sidebar, titlebar and footer | One continuous frame tone (or the native window tint), clear neutral selection, no ornament. |
| Key interactive surface | `ui/floq-surface.tsx` | Floq-owned opaque wrapper using semantic CSS surfaces; used for the task composer. |
| Content | Shared Card, `.material-content`, `PermissionsGroup`, `SettingsGroup` | Tonal panel without border or shadow; `tone="attention"` when it waits for the user. |
| Signature | `agents/flock-wire.tsx` | Agents perched on a wire: Home and sign-in only. Static. |
| Controls | Existing shadcn Button/Input/Select/Switch/etc. | Shared sizes, keyboard semantics, focus, disabled and validation states. Avoid separate feature-local copies. |
| Transient layers | Shared Dialog/Popover/Menu/Sheet | Opaque surface, one hairline, one shadow step, collision handling and focus restoration. |
| Notifications | Shared Sonner adapter and `.cn-toast` recipes | Plain opaque card that opens from the notch at the top center; status icon well, readable title/description, accessible close/action controls. |
| Loading | Shared Skeleton backed by `AsciiSkeleton` | Actual content geometry; task cards show title, body, badge and avatar placeholders instead of giant texture blocks. |
| Navigation motion | `lib/view-transition.ts` | Native feature-detected content crossfade, static sidebar, direct terminal/canvas changes, reduced-motion fallback. |

## Appearance preferences

Native Mica, Acrylic, Vibrancy and Solid preferences control the OS window material where supported. Floq CSS surfaces are separate and retain reduced-transparency and forced-color fallbacks.

Runtime CSS is canonical; `docs/DESIGN.md` lists the accepted values. Both themes use petrol-tinted neutrals. Flowless orange remains `#f97316`; high-contrast ink and hover/focus variants remain separate semantic roles.
