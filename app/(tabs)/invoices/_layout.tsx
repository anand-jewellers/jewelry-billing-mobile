// app\(tabs)\invoices\_layout.tsx


import { Stack } from 'expo-router';
import { colors } from '../../../src/theme';

export const unstable_settings = {
  initialRouteName: 'index',
};

export default function InvoicesLayout() {
  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: colors.background },
      }}
    >
      <Stack.Screen name="index" options={{ title: 'Invoices' }} />
      <Stack.Screen name="new" options={{ title: 'New Invoice' }} />
      <Stack.Screen name="repair" options={{ title: 'Repair / Service' }} />
      <Stack.Screen name="purchase" options={{ title: 'Cash Purchase' }} />
      <Stack.Screen name="[id]" options={{ title: 'Invoice Details' }} />
    </Stack>
  );
}