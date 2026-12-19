type MathFact = { explanation: string; challenge: string; solution: string; question: string };

const facts: MathFact[] = [
  {
    explanation: 'Сума перших n непарних чисел дорівнює n². Наприклад, 1 + 3 + 5 + 7 = 16 = 4².',
    challenge: 'Яка сума перших шести непарних чисел?',
    solution: '6² = 36. Додавання наступного непарного числа добудовує квадрат до наступного розміру.',
    question: 'Поясни, чому сума перших непарних чисел утворює квадрат. Наведи приклад.',
  },
  {
    explanation: 'Число ділиться на 9, якщо сума його цифр ділиться на 9. Наприклад, 234 ділиться на 9, бо 2 + 3 + 4 = 9.',
    challenge: 'Чи ділиться 729 на 9?',
    solution: 'Так. 7 + 2 + 9 = 18, а 18 ділиться на 9.',
    question: 'Поясни ознаку подільності на 9 і дай два приклади для практики.',
  },
  {
    explanation: 'У будь-якого трикутника на площині сума внутрішніх кутів дорівнює 180°.',
    challenge: 'Два кути трикутника дорівнюють 40° і 65°. Який третій?',
    solution: '180° − 40° − 65° = 75°.',
    question: 'Поясни, чому сума кутів трикутника дорівнює 180°, і наведи приклад.',
  },
];

export function dailyMathFact(date: Date): MathFact {
  const day = Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000);
  return facts[((day % facts.length) + facts.length) % facts.length];
}
