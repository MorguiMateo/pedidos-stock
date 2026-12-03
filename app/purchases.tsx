import React from 'react';
import { Redirect } from 'expo-router';
import { useWorkspace } from '../src/lib/workspace';
import PurchasesScreen from '../src/features/purchases/PurchasesScreen';

export default function PurchasesRoute() {
  const { data } = useWorkspace();
  return data?.profile?.role === 'admin' ? <PurchasesScreen /> : <Redirect href="/" />;
}
