/** Paint an illustrated torso on [-100,100] in both axes, under the head. */
export interface BodyPaint {
	fill: string;
	ink: string;
	accent: string;
	light: string;
	shade: string;
	breath: number;
	voice: number;
	energy: number;
	pulse: number;
	look: number;
	sleep: number;
	detail: boolean;
	shoulders: boolean;
}
