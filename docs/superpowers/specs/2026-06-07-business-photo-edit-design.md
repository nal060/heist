# Business Photo Editing in "Información del Negocio"

**Date:** 2026-06-07  
**Status:** Approved

## Overview

Add photo picking and uploading to the existing business edit profile screen (`app/business-edit-profile.tsx`). When a business owner taps "Información del negocio" from the profile tab, they can view their current photo and change it.

## Layout

A full-width photo banner sits at the top of the edit form, above all text fields. It always shows the current business photo (or a placeholder icon if none). A semi-transparent dark overlay with a camera icon and "Cambiar foto" label sits on top of the banner to signal tappability.

## Interaction

Tapping the banner triggers an `Alert.alert` action sheet with three options:
- **Galería de fotos** — opens the device photo library via `expo-image-picker`
- **Tomar foto** — opens the camera via `expo-image-picker`
- **Cancelar** — dismisses

After picking, the banner immediately previews the selected image locally. No upload happens yet.

## Save flow

When the user presses "Guardar cambios":
1. If a new photo URI was selected, upload it via the existing `uploadBusinessPhoto(uri)` → get public URL
2. Call `updateBusiness(business.id, { name, description, address, phone, latitude, longitude, photo_url })` — all fields in one call, including the new `photo_url` if changed
3. Navigate back to the profile screen

If the user cancels or navigates back without saving, the new photo is discarded (local state only).

## Data layer

No new data functions required. Existing functions cover everything:
- `uploadBusinessPhoto(uri): Promise<string>` — uploads to `business-photos` storage bucket
- `updateBusiness(id, updates)` — already accepts `photo_url` in its `updates` parameter

## Profile screen simplification

The profile screen (`app/(business-tabs)/profile.tsx`) currently makes a separate `getBusinessPhotos()` call to get the photo, but the `Business` object returned by `getBusinessForUser()` already has `photo_url`. As part of this change, remove the `getBusinessPhotos` call and read `biz.photo_url` directly. This eliminates an unnecessary DB round-trip and makes the profile reflect `businesses.photo_url` (the authoritative source updated by the edit screen).

## Files changed

| File | Change |
|------|--------|
| `app/business-edit-profile.tsx` | Add `photoUri` state, photo banner UI, `Alert` action sheet, upload logic in `handleSave` |
| `app/(business-tabs)/profile.tsx` | Remove `getBusinessPhotos` call; use `biz.photo_url` directly |
| `src/constants/strings.ts` | Add strings for banner label and action sheet options |

## Out of scope

- Multiple photos / photo gallery management
- Photo cropping beyond what `expo-image-picker`'s `allowsEditing` provides
- Deleting the current photo (replacing is sufficient)
