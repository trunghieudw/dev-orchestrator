import { useState } from 'react'
import type { SetupStatus } from '../types'
import { ConnectWizard } from './ConnectWizard'
import { MagicWandIntro } from './MagicWandIntro'

type Props = {
  status: SetupStatus
  initialPhase?: 'intro' | 'wizard'
  onCompleted: (nextStatus: SetupStatus, message: string) => Promise<void> | void
  onExitToApp?: () => void
}

export function WelcomeOnboardingView({ status, initialPhase = 'intro', onCompleted, onExitToApp }: Props) {
  const [phase, setPhase] = useState<'intro' | 'wizard'>(initialPhase)

  if (phase === 'wizard') {
    return (
      <ConnectWizard
        status={status}
        onBackToIntro={() => setPhase('intro')}
        onCancelToApp={onExitToApp}
        onCompleted={onCompleted}
      />
    )
  }

  return (
    <MagicWandIntro
      hasConfigured={status.hasJiraPat}
      onStartConnect={() => setPhase('wizard')}
      onEnterApp={onExitToApp}
    />
  )
}
