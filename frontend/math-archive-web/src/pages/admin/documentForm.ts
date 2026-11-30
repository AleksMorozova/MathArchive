import { z } from 'zod';

export const allowedExtensions = ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'png', 'jpg', 'jpeg'];
export const maxFileSize = 20 * 1024 * 1024;
const materialScopes = ['grade', 'general'] as const;

const schema = z.object({
  title: z.string().min(1, 'Введіть назву матеріалу').max(200, 'Назва не може містити більше ніж 200 символів'),
  description: z.string().max(2000, 'Опис не може містити більше ніж 2000 символів').optional(),
  materialScope: z.enum(materialScopes),
  trainerPublished: z.boolean(),
  trainerGrades: z.array(z.number().int().min(5).max(11)),
  grade: z.number().min(5, 'Оберіть клас від 5 до 11').max(11, 'Оберіть клас від 5 до 11').nullable(),
  topic: z.string().min(1, 'Вкажіть тему').max(150, 'Тема не може містити більше ніж 150 символів'),
  documentType: z.string().min(1, 'Оберіть тип матеріалу'),
  file: z.instanceof(File).optional()
});

export type DocumentForm = z.infer<typeof schema>;

export function documentFormSchema(mode: 'create' | 'edit', maximumTrainerSize: number) {
  return schema.superRefine((value, context) => {
    if (value.documentType !== 'InteractiveTrainer' && value.materialScope === 'grade' && value.grade === null) {
      context.addIssue({ code: 'custom', path: ['grade'], message: 'Оберіть клас' });
    }
    if (value.documentType === 'InteractiveTrainer' && value.trainerGrades.length === 0) {
      context.addIssue({ code: 'custom', path: ['trainerGrades'], message: 'Оберіть хоча б один клас' });
    }
    if (mode === 'create' && !value.file) {
      context.addIssue({ code: 'custom', path: ['file'], message: 'Оберіть файл' });
    }
    if (value.file) {
      const extension = value.file.name.split('.').pop()?.toLowerCase();
      if (!extension || !(value.documentType === 'InteractiveTrainer' ? ['html'] : allowedExtensions).includes(extension)) {
        context.addIssue({ code: 'custom', path: ['file'], message: 'Цей формат файлу не підтримується' });
      }
      if (value.file.size > (value.documentType === 'InteractiveTrainer' ? maximumTrainerSize : maxFileSize)) {
        context.addIssue({ code: 'custom', path: ['file'], message: value.documentType === 'InteractiveTrainer' ? `Розмір HTML-файлу не повинен перевищувати ${Math.round(maximumTrainerSize / 1024)} КБ` : 'Розмір файлу не повинен перевищувати 20 МБ' });
      }
    }
  });
}

export function documentFormData(values: DocumentForm) {
  const data = new FormData();
  data.append('title', values.title);
  data.append('description', values.description ?? '');
  if (values.materialScope === 'grade' && values.grade !== null) {
    data.append('grade', String(values.grade));
  }
  data.append('topic', values.topic);
  data.append('documentType', values.documentType);
  if (values.documentType === 'InteractiveTrainer') data.append('trainerPublished', String(values.trainerPublished));
  if (values.documentType === 'InteractiveTrainer') values.trainerGrades.forEach(grade => data.append('trainerGrades', String(grade)));
  if (values.file) data.append('file', values.file);
  return data;
}
