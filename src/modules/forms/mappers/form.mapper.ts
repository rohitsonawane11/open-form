import type { Form } from '../entities/form.entity';
import { FormResponseDto } from '../dto/form-response.dto';
import { PublicFormDto } from '../dto/public-form.dto';
import type { PublishedSnapshot } from '../types/form-schema.types';

/**
 * Entity → response shape, in one place (same pattern as AuthMapper).
 *
 * Nothing returns the entity directly: the entity is the database shape, and
 * anything added to it later — a column, a joined `user` carrying a password
 * hash — would leak into every response the moment it is added.
 */
export class FormMapper {
  static toResponse(form: Form): FormResponseDto {
    const dto = new FormResponseDto();

    dto.id = form.id;
    dto.title = form.title;
    dto.description = form.description;
    dto.slug = form.slug;
    dto.status = form.status;
    dto.draftSchema = form.draftSchema;
    dto.draftSettings = form.draftSettings;
    dto.draftRevision = form.draftRevision;
    dto.publishedSnapshot = form.publishedSnapshot;
    dto.publicationVersion = form.publicationVersion;
    dto.publishedAt = form.publishedAt?.toISOString() ?? null;
    dto.createdAt = form.createdAt.toISOString();
    dto.updatedAt = form.updatedAt.toISOString();

    // Note what is absent: createdBy. The owner already knows who they are,
    // and echoing it back invites clients to start sending it (PRD §3).
    return dto;
  }

  static toResponseList(forms: Form[]): FormResponseDto[] {
    return forms.map((form) => FormMapper.toResponse(form));
  }

  /**
   * The anonymous view. Everything here comes from the SNAPSHOT, never from
   * the draft columns — that separation is the whole point of PRD §7: edits
   * made since the last publish must not reach a visitor.
   */
  static toPublic(form: Form, snapshot: PublishedSnapshot): PublicFormDto {
    const dto = new PublicFormDto();

    dto.slug = form.slug;
    dto.publicationVersion = form.publicationVersion;
    dto.title = snapshot.title;
    dto.description = snapshot.description;
    dto.fields = snapshot.fields;
    dto.submitText = snapshot.submitText;
    dto.successMessage = snapshot.successMessage;

    return dto;
  }
}
