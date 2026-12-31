import { registerDecorator, type ValidationOptions } from "class-validator";
import { isCommentBody } from "../../../domain/reviewComment";

/** #2377 レビューへのコメントの本文（1,000 文字まで。空白だけの本文は受け付けない）。前後の空白は取り除かない */
export function IsCommentBody(validationOptions?: ValidationOptions) {
	return function (object: object, propertyName: string) {
		registerDecorator({
			name: "isCommentBody",
			target: object.constructor,
			propertyName,
			options: validationOptions,
			validator: {
				validate: isCommentBody,
				defaultMessage: () => `${propertyName} must be 1 to 1000 characters and must not be blank`,
			},
		});
	};
}
