import { registerDecorator, type ValidationOptions } from "class-validator";
import { isStorableText } from "../../../domain/storableText";

/** #2377 DB に保存できる文字だけの文。U+0000 と途中で切れた絵文字は、書き込みで 500 になるため、入力の検査で断る */
export function IsStorableText(validationOptions?: ValidationOptions) {
	return function (object: object, propertyName: string) {
		registerDecorator({
			name: "isStorableText",
			target: object.constructor,
			propertyName,
			options: validationOptions,
			validator: {
				validate: (value: unknown) => typeof value === "string" && isStorableText(value),
				defaultMessage: () => `${propertyName} must not contain characters that cannot be stored`,
			},
		});
	};
}
