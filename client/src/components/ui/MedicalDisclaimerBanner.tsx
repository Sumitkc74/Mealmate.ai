export interface MedicalDisclaimerBannerProps {
  compact?: boolean;
  className?: string;
}

export function MedicalDisclaimerBanner({ compact = false, className = '' }: MedicalDisclaimerBannerProps) {
  if (compact) {
    return (
      <div
        role="note"
        aria-label="Medical and Dietary Disclaimer"
        className={`rounded border border-amber-200 bg-amber-50/70 p-3 text-xs text-amber-900 ${className}`}
      >
        <span className="font-semibold">Health &amp; Allergen Disclaimer:</span> Nutrition values and suggestions are estimates, not medical advice. Always check food labels if you have a severe allergy or medical condition.
      </div>
    );
  }

  return (
    <div
      role="note"
      aria-label="Medical and Allergen Safety Notice"
      className={`rounded-lg border border-amber-200 bg-amber-50/80 p-4 md:p-5 text-amber-950 shadow-xs ${className}`}
    >
      <div className="space-y-1 text-xs md:text-sm">
        <h2 className="font-semibold text-amber-900 tracking-tight">
          Important Medical, Dietary &amp; Allergen Notice
        </h2>
        <p className="text-amber-800/90 leading-relaxed text-xs">
          MealMate helps you plan meals and learn about food. It is <strong className="font-semibold text-amber-950">not</strong> a doctor, dietitian, or medical device.
        </p>
        <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-amber-800">
          <li>Nutrition values (calories, protein, carbs, fat, and sodium) are estimates.</li>
          <li>Always check the food label yourself for allergens and substitutes.</li>
          <li>Talk to a doctor or dietitian before making a big change to your diet.</li>
        </ul>
      </div>
    </div>
  );
}
