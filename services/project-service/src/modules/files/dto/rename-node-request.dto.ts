import { IsNodeName } from '../decorators/is-node-name.decorator';

export class RenameNodeRequestDto {
  @IsNodeName()
  newName!: string;
}
