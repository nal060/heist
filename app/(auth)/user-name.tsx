import { useState } from 'react';
import { StyleSheet } from 'react-native';
import { useRouter } from 'expo-router';
import { spacing, typography } from '../../src/theme';
import { strings } from '../../src/constants/strings';
import ScreenShell from '../../src/components/ui/ScreenShell';
import FormField from '../../src/components/ui/FormField';
import PageDots from '../../src/components/ui/PageDots';
import Button from '../../src/components/ui/Button';

export default function UserNameScreen() {
  const router = useRouter();
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [firstError, setFirstError] = useState('');
  const [lastError, setLastError] = useState('');

  const handleNext = () => {
    const trimmedFirst = firstName.trim();
    const trimmedLast = lastName.trim();

    setFirstError(trimmedFirst ? '' : strings.userName.firstNameRequired);
    setLastError(trimmedLast ? '' : strings.userName.lastNameRequired);
    if (!trimmedFirst || !trimmedLast) return;

    router.push({
      pathname: '/(auth)/user-location',
      params: { firstName: trimmedFirst, lastName: trimmedLast },
    });
  };

  return (
    <ScreenShell
      title={strings.userName.title}
      subtitle={strings.userName.subtitle}
      titleStyle={styles.title}
      subtitleStyle={styles.subtitle}
      footer={
        <>
          <PageDots total={4} current={2} />
          <Button label={strings.common.next} onPress={handleNext} size="lg" fullWidth />
        </>
      }
    >
      <FormField
        label={strings.userName.firstNameLabel}
        value={firstName}
        onChangeText={setFirstName}
        placeholder={strings.userName.firstNamePlaceholder}
        autoCapitalize="words"
        autoFocus
        error={firstError}
      />
      <FormField
        label={strings.userName.lastNameLabel}
        value={lastName}
        onChangeText={setLastName}
        placeholder={strings.userName.lastNamePlaceholder}
        autoCapitalize="words"
        error={lastError}
      />
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  title: {
    letterSpacing: 1,
    marginBottom: spacing.lg,
  },
  subtitle: {
    fontSize: typography.fontSize.base,
    lineHeight: typography.fontSize.base * typography.lineHeight.relaxed,
    marginBottom: spacing.xxxl,
    textAlign: 'center',
  },
});
