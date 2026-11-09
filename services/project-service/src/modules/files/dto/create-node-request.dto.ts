import { IsIn, IsOptional, IsString } from 'class-validator';
import { IsNodeName } from '../decorators/is-node-name.decorator';

export class CreateNodeRequestDto {
  @IsNodeName()
  name!: string;

  @IsIn(['file', 'folder'])
  type!: 'file' | 'folder';

  /** Folder to create the node in; the project root when omitted. */
  @IsOptional()
  @IsString()
  parentId?: string;
}
