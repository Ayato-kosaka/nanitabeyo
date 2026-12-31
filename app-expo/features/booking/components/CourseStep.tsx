import type { GuestBookingPage, GuestCourse } from "@shared/contracts/guestBooking";
import { coursesForParty } from "@shared/domain/guestBooking";
import React from "react";
import { StyleSheet, View } from "react-native";
import { ChoiceRow } from "@/features/booking/components/ChoiceRow";
import { Block, Chip } from "@/features/booking/components/parts";
import { useBookingFormat } from "@/features/booking/lib/format";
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
					<ChoiceRow
						name={i18n.t("Booking.courseNone")}
						note={i18n.t("Booking.courseNoneNote")}
						isSelected={courseId === null}
						onPress={() => onCourse(null)}
						testID="booking-course-none"
					/>
					{courses.map((course, index) => (
						<ChoiceRow
							key={course.id}
							name={course.name}
							note={priceOf(course)}
							description={course.description}
							imageUrl={course.imageUrls[0]}
							isSelected={courseId === course.id}
							isLast={index === courses.length - 1}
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

const styles = StyleSheet.create({
	seats: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
