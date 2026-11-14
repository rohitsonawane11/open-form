import type {
  FormSchema,
  FormSettings,
} from '../../forms/types/form-schema.types';
import type { TemplateCategory } from '../entities/template.entity';

/**
 * What the gallery returns. `schema` is included so a client can preview the
 * questions before committing to creating a form.
 */
export class TemplateResponseDto {
  id: string;
  title: string;
  description: string | null;
  category: TemplateCategory;
  schema: FormSchema;
  settings: FormSettings;

  /** Convenience for the gallery card — the client would otherwise count. */
  fieldCount: number;
}
