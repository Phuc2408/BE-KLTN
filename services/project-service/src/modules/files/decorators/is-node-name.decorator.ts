import { applyDecorators } from '@nestjs/common';
import { IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { Trim } from '../../../shared/validation';

/** One path segment: no separators, and not `.` or `..`. */
export const NODE_NAME = /^(?!\.{1,2}$)[^/\\]+$/;

/** A file or folder name: one trimmed path segment of 1 to 255 characters. */
export function IsNodeName(): PropertyDecorator {
  return applyDecorators(
    Trim(),
    IsString(),
    MinLength(1),
    MaxLength(255),
    Matches(NODE_NAME, { message: 'name must not contain / or \\ and must not be . or ..' }),
  );
}
