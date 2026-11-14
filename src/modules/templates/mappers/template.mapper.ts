import type { TemplateResponseDto } from '../dto/template-response.dto';
import type { Template } from '../entities/template.entity';

/** Static, like FormMapper — no state, so no reason to inject it. */
export class TemplateMapper {
  static toResponse(template: Template): TemplateResponseDto {
    return {
      id: template.id,
      title: template.title,
      description: template.description,
      category: template.category,
      schema: template.schema,
      settings: template.settings,
      fieldCount: template.schema.fields.length,
    };
  }

  static toResponseList(templates: Template[]): TemplateResponseDto[] {
    return templates.map((template) => TemplateMapper.toResponse(template));
  }
}
