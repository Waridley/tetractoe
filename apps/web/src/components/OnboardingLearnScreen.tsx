interface OnboardingLearnScreenProps {
  onViewRules: () => void;
  onPlayTutorial: () => void;
  onContinue: () => void;
}

export function OnboardingLearnScreen({
  onViewRules,
  onPlayTutorial,
  onContinue,
}: OnboardingLearnScreenProps) {
  return (
    <section className="join-card onboarding-card" aria-labelledby="onboarding-learn-heading">
      <h1 id="onboarding-learn-heading">Learn the interface</h1>
      <p>
        Your display name and settings are saved. Would you like to view the rules or play the
        tutorial to learn the interface before you start?
      </p>
      <p>
        The rules are based on Quarto, a classic four-in-a-line game. You can also open the rules
        overview or start the tutorial from the main menu at any time.
      </p>

      <div className="toolbar onboarding-learn-actions">
        <button type="button" onClick={onViewRules}>
          View rules
        </button>
        <button type="button" onClick={onPlayTutorial}>
          Play tutorial
        </button>
        <button type="button" className="secondary" onClick={onContinue}>
          Go to main menu
        </button>
      </div>
    </section>
  );
}
