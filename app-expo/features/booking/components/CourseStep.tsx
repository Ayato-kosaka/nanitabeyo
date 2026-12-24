import type { GuestBookingPage, GuestCourse } from "@shared/contracts/guestBooking";
import { coursesForParty } from "@shared/domain/guestBooking";
import { Image } from "expo-image";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { Palette } from "@/constants/Palette";
import { useThemedStyles } from "@/contexts/ThemeProvider";
import { Block, Chip } from "@/features/booking/components/parts";
import { useBookingFormat } from "@/features/booking/lib/format";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { useHaptics } from "@/hooks/useHaptics";
import i18n from "@/lib/i18n";

/** コースと席の種類。どちらも «選ばない»（席だけ・おまかせ）が最初の値 */
export function CourseStep({
	page,
	partySize,
	courseId,
	seatTypeId,
	onCourse,
	onSeat,
}: {
	page: GuestBookingPage;
	partySize: number;
	courseId: string | null;
	seatTypeId: string | null;
	onCourse: (id: string | null) => void;
	onSeat: (id: string | null) => void;
}) {
	const styles = useThemedStyles(createStyles);
	const { money } = useBookingFormat();
	const courses = coursesForParty(page.courses, partySize);
	const priceOf = ({ priceAmount, priceCurrency, priceUnit, durationMinutes }: GuestCourse) =>
		[
			priceAmount === null
				? null
				: i18n.t(priceUnit === "person" ? "Booking.pricePerson" : "Booking.priceGroup", {
						price: money(priceAmount, priceCurrency),
					}),
			durationMinutes === null ? null : i18n.t("Booking.courseMinutes", { n: durationMinutes }),
		]
			.filter(Boolean)
			.join(i18n.t("Booking.listSeparator"));
	return (
		<>
			{courses.length > 0 && (
				<View accessibilityRole="radiogroup" accessibilityLabel={i18n.t("Booking.course")}>
					<Row
						name={i18n.t("Booking.courseNone")}
						note={i18n.t("Booking.courseNoneNote")}
						isSelected={courseId === null}
						onPress={() => onCourse(null)}
						testID="booking-course-none"
					/>
					{courses.map((course) => (
						<Row
							key={course.id}
							name={course.name}
							note={priceOf(course)}
							description={course.description}
							imageUrl={course.imageUrls[0]}
							isSelected={courseId === course.id}
							onPress={() => onCourse(course.id)}
							testID={`booking-course-${course.id}`}
						/>
					))}
				</View>
			)}
			{page.seatTypes.length > 1 && (
				<Block title={i18n.t("Booking.seat")}>
					<View style={styles.seats} accessibilityRole="radiogroup" accessibilityLabel={i18n.t("Booking.seat")}>
						<Chip
							role="radio"
							label={i18n.t("Booking.seatAny")}
							isSelected={seatTypeId === null}
							onPress={() => onSeat(null)}
						/>
						{page.seatTypes.map((seat) => (
							<Chip
								key={seat.id}
								role="radio"
								label={seat.name}
								isSelected={seatTypeId === seat.id}
								onPress={() => onSeat(seat.id)}
							/>
						))}
					</View>
				</Block>
			)}
		</>
	);
}

function Row({
	name,
	note,
	description,
	imageUrl,
	isSelected,
	onPress,
	testID,
}: {
	name: string;
	note: string;
	description?: string | null;
	imageUrl?: string;
	isSelected: boolean;
	onPress: () => void;
	testID?: string;
}) {
	const styles = useThemedStyles(createStyles);
	const { selectionChanged } = useHaptics();
	return (
		<Pressable
			onPress={() => {
				selectionChanged();
				onPress();
			}}
			accessibilityRole="radio"
			accessibilityState={{ checked: isSelected }}
			accessibilityLabel={`${name} ${note}`}
			testID={testID}
			style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
			<View style={[styles.radio, isSelected && styles.radioOn]}>
				{isSelected ? <View style={styles.dot} /> : null}
			</View>
			<View style={styles.text}>
				<Text {...localeTextProps(i18n.locale, styles.name)}>{name}</Text>
				{note ? <Text {...localeTextProps(i18n.locale, styles.note)}>{note}</Text> : null}
				{description ? <Text {...localeTextProps(i18n.locale, styles.note)}>{description}</Text> : null}
			</View>
			{imageUrl ? <Image source={{ uri: imageUrl }} style={styles.image} contentFit="cover" /> : null}
		</Pressable>
	);
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		seats: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
		row: {
			flexDirection: "row",
			alignItems: "flex-start",
			gap: 12,
			minHeight: 56,
			paddingVertical: 14,
			borderBottomWidth: 1,
			borderBottomColor: c.borderMuted,
		},
		pressed: { opacity: 0.6 },
		radio: {
			width: 22,
			height: 22,
			borderRadius: 11,
			borderWidth: 1.5,
			borderColor: c.textSecondary,
			alignItems: "center",
			justifyContent: "center",
		},
		radioOn: { borderWidth: 2, borderColor: c.borderContrast },
		dot: { width: 12, height: 12, borderRadius: 6, backgroundColor: c.borderContrast },
		text: { flex: 1, gap: 3 },
		name: { fontSize: 15, lineHeight: 22, fontWeight: "700", color: c.textPrimaryAlt },
		note: { fontSize: 13, lineHeight: 19, color: c.textSecondary },
		image: { width: 72, height: 72, borderRadius: 10, backgroundColor: c.surfacePlaceholder },
	});
