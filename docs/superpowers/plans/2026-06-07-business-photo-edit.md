# Business Photo Editing in "Información del Negocio" Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let business owners change their profile photo from the "Información del negocio" edit screen.

**Architecture:** Add a full-width tappable photo banner at the top of `business-edit-profile.tsx`. Tapping shows an `Alert` action sheet (gallery / camera). The user sees a local preview; upload only happens on "Guardar cambios" so cancelling wastes nothing. The profile screen is simplified to read `biz.photo_url` directly instead of making a separate `getBusinessPhotos` call.

**Tech Stack:** React Native (`Alert`, `TouchableOpacity`), `expo-image-picker`, `expo-image`, existing `uploadBusinessPhoto` + `updateBusiness` functions from `src/data/auth.ts`

---

### Task 1: Add strings

**Files:**
- Modify: `src/constants/strings.ts`

No test framework exists in this project — verify by manual inspection after each task.

- [ ] **Step 1: Add photo strings to `businessProfileEdit`**

Open `src/constants/strings.ts`. Find the `businessProfileEdit` block (around line 613) and add three new keys:

```ts
  businessProfileEdit: {
    title: 'Información del negocio',
    subtitle: 'Aquí puedes ver y editar la información registrada de tu negocio.',
    descriptionLabel: 'Descripción del negocio',
    nameLabel: 'Nombre',
    addressLabel: 'Dirección',
    phoneLabel: 'Teléfono',
    save: 'Guardar cambios',
    changePhoto: 'Cambiar foto',
    photoSheetTitle: 'Foto del negocio',
    photoSheetLibrary: 'Galería de fotos',
    photoSheetCamera: 'Tomar foto',
  },
```

- [ ] **Step 2: Verify no TypeScript errors**

```bash
cd /Users/tommy/Documents/heist && npx tsc --noEmit 2>&1 | head -20
```

Expected: no errors (or only pre-existing errors unrelated to strings.ts).

- [ ] **Step 3: Commit**

```bash
git add src/constants/strings.ts
git commit -m "feat: add photo edit strings to businessProfileEdit"
```

---

### Task 2: Add photo banner to business-edit-profile.tsx

**Files:**
- Modify: `app/business-edit-profile.tsx`

- [ ] **Step 1: Add imports**

Replace the existing import block at the top of `app/business-edit-profile.tsx` with:

```tsx
import { useState, useEffect, useCallback, useRef } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Keyboard,
  Alert,
} from 'react-native';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { colors, typography, spacing, borderRadius } from '../src/theme';
import { strings } from '../src/constants/strings';
import { useAuth } from '../src/context/AuthContext';
import { getBusinessForUser, updateBusiness, uploadBusinessPhoto } from '../src/data/auth';
import { searchAddresses, getPlaceDetails } from '../src/lib/googlePlaces';
import type { Business } from '../src/types';
import ScreenShell from '../src/components/ui/ScreenShell';
import FormField from '../src/components/ui/FormField';
import Button from '../src/components/ui/Button';
```

- [ ] **Step 2: Add photo state**

Inside `BusinessEditProfileScreen`, after the existing state declarations (after `const [addressError, setAddressError] = useState('');`), add:

```tsx
const [currentPhotoUrl, setCurrentPhotoUrl] = useState<string | null>(null);
const [newPhotoUri, setNewPhotoUri] = useState<string | null>(null);
```

- [ ] **Step 3: Populate currentPhotoUrl when business loads**

In the `loadBusiness` callback, after `setPhone(biz.phone || '')`, add:

```tsx
setCurrentPhotoUrl(biz.photo_url ?? null);
```

The full relevant section of `loadBusiness` should look like:

```tsx
if (biz) {
  setBusiness(biz);
  setName(biz.name);
  setDescription(biz.description || '');
  setAddress(biz.address);
  setPhone(biz.phone || '');
  setCurrentPhotoUrl(biz.photo_url ?? null);
  setSelectedPlaceId('existing');
  setCoords({ latitude: biz.latitude, longitude: biz.longitude });
}
```

- [ ] **Step 4: Add photo picker handler**

Add this function after the `selectSuggestion` function and before `handleSave`:

```tsx
const handleChangePhoto = () => {
  Alert.alert(
    strings.businessProfileEdit.photoSheetTitle,
    undefined,
    [
      {
        text: strings.businessProfileEdit.photoSheetLibrary,
        onPress: async () => {
          const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
          if (status !== 'granted') return;
          const result = await ImagePicker.launchImageLibraryAsync({
            mediaTypes: ImagePicker.MediaTypeOptions.Images,
            allowsEditing: true,
            aspect: [4, 3],
            quality: 0.8,
          });
          if (!result.canceled && result.assets[0]) {
            setNewPhotoUri(result.assets[0].uri);
          }
        },
      },
      {
        text: strings.businessProfileEdit.photoSheetCamera,
        onPress: async () => {
          const { status } = await ImagePicker.requestCameraPermissionsAsync();
          if (status !== 'granted') return;
          const result = await ImagePicker.launchCameraAsync({
            allowsEditing: true,
            aspect: [4, 3],
            quality: 0.8,
          });
          if (!result.canceled && result.assets[0]) {
            setNewPhotoUri(result.assets[0].uri);
          }
        },
      },
      { text: strings.common.cancel, style: 'cancel' },
    ],
  );
};
```

- [ ] **Step 5: Upload photo inside handleSave**

In `handleSave`, before the final `setSaving(true)` / `updateBusiness` call, add the photo upload step. The relevant block at the end of `handleSave` should become:

```tsx
setSaving(true);
setError(null);
try {
  let photoUrl: string | null = currentPhotoUrl;
  if (newPhotoUri) {
    photoUrl = await uploadBusinessPhoto(newPhotoUri);
  }

  await updateBusiness(business.id, {
    name: name.trim(),
    description: description.trim() || null,
    address: address.trim(),
    phone: phone.trim() || null,
    ...(finalCoords && { latitude: finalCoords.latitude, longitude: finalCoords.longitude }),
    ...(photoUrl !== currentPhotoUrl && { photo_url: photoUrl }),
  });
  router.back();
} catch (err: unknown) {
  const message = err instanceof Error ? err.message : strings.common.error;
  setError(message);
} finally {
  setSaving(false);
}
```

- [ ] **Step 6: Add photo banner JSX**

Inside the `return` block, add the photo banner as the **first child** inside `<ScreenShell ...>`, before the first `<FormField>`:

```tsx
{/* Photo banner */}
<TouchableOpacity
  style={styles.photoBanner}
  onPress={handleChangePhoto}
  activeOpacity={0.85}
  accessibilityRole="button"
  accessibilityLabel={strings.businessProfileEdit.changePhoto}
>
  {newPhotoUri || currentPhotoUrl ? (
    <Image
      source={{ uri: newPhotoUri ?? currentPhotoUrl! }}
      style={styles.bannerImage}
      contentFit="cover"
      transition={200}
    />
  ) : (
    <View style={styles.bannerPlaceholder}>
      <Ionicons name="storefront-outline" size={40} color={colors.gray[300]} />
    </View>
  )}
  <View style={styles.bannerOverlay}>
    <Ionicons name="camera-outline" size={20} color={colors.white} />
    <Text style={styles.bannerOverlayText}>{strings.businessProfileEdit.changePhoto}</Text>
  </View>
</TouchableOpacity>
```

- [ ] **Step 7: Add banner styles**

At the bottom of the file, add these keys to `StyleSheet.create`. The file has two style objects — `addressStyles` (defined separately) and an implicit main `styles` object. Add to the **main** `addressStyles` is already separate; you need to create a `styles` object or add to it.

Looking at the existing file, there is no `styles` `StyleSheet.create` — only `addressStyles`. Add a new `styles` at the very bottom:

```tsx
const styles = StyleSheet.create({
  photoBanner: {
    width: '100%',
    height: 160,
    borderRadius: borderRadius.lg,
    overflow: 'hidden',
    backgroundColor: colors.gray[100],
    borderWidth: 1,
    borderColor: colors.gray[200],
    marginBottom: spacing.lg,
  },
  bannerImage: {
    width: '100%',
    height: '100%',
  },
  bannerPlaceholder: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bannerOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0, 0, 0, 0.32)',
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: spacing.sm,
  },
  bannerOverlayText: {
    fontSize: typography.fontSize.sm,
    fontWeight: typography.fontWeight.semibold,
    color: colors.white,
  },
});
```

- [ ] **Step 8: Verify TypeScript**

```bash
cd /Users/tommy/Documents/heist && npx tsc --noEmit 2>&1 | head -30
```

Expected: no new errors.

- [ ] **Step 9: Commit**

```bash
git add app/business-edit-profile.tsx
git commit -m "feat: add photo banner and upload to business edit profile screen"
```

---

### Task 3: Simplify profile.tsx to use biz.photo_url directly

**Files:**
- Modify: `app/(business-tabs)/profile.tsx`

- [ ] **Step 1: Remove getBusinessPhotos import**

In `app/(business-tabs)/profile.tsx`, change the data import line from:

```tsx
import { getBusinessForUser, getBusinessPhotos } from '../../src/data/auth';
```

to:

```tsx
import { getBusinessForUser } from '../../src/data/auth';
```

- [ ] **Step 2: Remove photoUrl state and getBusinessPhotos call**

Remove the `photoUrl` state declaration and its setter from `loadProfile`. The current `loadProfile` looks like:

```tsx
const loadProfile = useCallback(async () => {
  if (!user) return;
  setError(null);

  try {
    const biz = await getBusinessForUser(user.id);
    setBusiness(biz);

    if (biz) {
      const photos = await getBusinessPhotos(biz.id);
      if (photos.length > 0) {
        setPhotoUrl(photos[0].photo_url);
      }
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : strings.common.error;
    setError(message);
  } finally {
    setLoading(false);
  }
}, [user]);
```

Replace with:

```tsx
const loadProfile = useCallback(async () => {
  if (!user) return;
  setError(null);

  try {
    const biz = await getBusinessForUser(user.id);
    setBusiness(biz);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : strings.common.error;
    setError(message);
  } finally {
    setLoading(false);
  }
}, [user]);
```

Also remove the `const [photoUrl, setPhotoUrl] = useState<string | null>(null);` line from the state declarations.

- [ ] **Step 3: Update JSX to read photo_url from business**

In the JSX, the photo is currently read from the `photoUrl` state variable. Change:

```tsx
{photoUrl ? (
  <Image source={{ uri: photoUrl }} style={styles.avatarImage} />
) : (
```

to:

```tsx
{business?.photo_url ? (
  <Image source={{ uri: business.photo_url }} style={styles.avatarImage} />
) : (
```

- [ ] **Step 4: Verify TypeScript**

```bash
cd /Users/tommy/Documents/heist && npx tsc --noEmit 2>&1 | head -30
```

Expected: no new errors.

- [ ] **Step 5: Commit**

```bash
git add "app/(business-tabs)/profile.tsx"
git commit -m "refactor: read business photo_url directly, remove redundant getBusinessPhotos call"
```

---

## Manual Testing Checklist

After all tasks are complete, test the following flows in the running app (business mode):

- [ ] Navigate to Profile tab → tap "Información del negocio"
- [ ] Verify the photo banner shows the existing business photo (or placeholder if none)
- [ ] Tap the banner → verify Alert shows with "Galería de fotos", "Tomar foto", "Cancelar"
- [ ] Pick a photo from the gallery → verify the banner updates to show the new photo preview
- [ ] Tap "Guardar cambios" → verify it uploads (brief spinner) and navigates back
- [ ] Verify the profile card now shows the updated photo
- [ ] Repeat picking a photo via camera
- [ ] Tap the banner → tap "Cancelar" → verify no change, no upload
- [ ] Edit other fields (name, phone) without changing photo → verify save still works and photo_url is unchanged
