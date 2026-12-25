import type { GuestBookingPage, GuestCourse } from "@shared/contracts/guestBooking";
import { coursesForParty } from "@shared/domain/guestBooking";
import { Armchair, UtensilsCrossed } from "lucide-react-native";
import React from "react";
import { StyleSheet, View } from "react-native";
import { ChoiceRow } from "@/features/booking/components/ChoiceRow";
import { Block, Chip } from "@/features/booking/components/parts";
import { useBookingFormat } from "@/features/booking/lib/format";
import i18n from "@/lib/i18n";

/** コースと席の種類。どちらも、選ばない場合の値（席のみ・指定なし）を初期値にする */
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
	const priceOf = ({ priceAmount, priceCurrency, priceUnit }: GuestCourse) =>
		priceAmount === null
			? undefined
			: i18n.t(priceUnit === "person" ? "Booking.pricePerson" : "Booking.priceGroup", {
					price: i18n.t("Booking.taxIncluded", { price: money(priceAmount, priceCurrency) }),
				});
	return (
		<>
			{courses.length > 0 && (
				<Block icon={UtensilsCrossed} title={i18n.t("Booking.course")}>
					<View style={styles.courses} accessibilityRole="radiogroup" accessibilityLabel={i18n.t("Booking.course")}>
						<ChoiceRow
							name={i18n.t("Booking.courseNone")}
							note={i18n.t("Booking.courseNoneNote")}
							isSelected={courseId === null}
							onPress={() => onCourse(null)}
							testID="booking-course-none"
						/>
						{courses.map((course) => (
							<ChoiceRow
								key={course.id}
								name={course.name}
								price={priceOf(course)}
								duration={
									course.durationMinutes === null
										? undefined
										: i18n.t("Booking.courseMinutes", { n: course.durationMinutes })
								}
								description={course.description}
								imageUrl={course.imageUrls[0]}
								isSelected={courseId === course.id}
								onPress={() => onCourse(course.id)}
								testID={`booking-course-${course.id}`}
							/>
						))}
					</View>
				</Block>
			)}
			{page.seatTypes.length > 1 && (
				<Block icon={Armchair} title={i18n.t("Booking.seat")}>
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
	courses: { gap: 12 },
	seats: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
});
