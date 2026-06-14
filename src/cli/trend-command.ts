import type { LLMMonitor } from "../core/index.js";
import type { ConsumptionAggregate } from "../core/type.js";

export type TrendCommandOptions = {
  core: LLMMonitor;
  model?: boolean | undefined;
  from: Date;
  to: Date;
};

export const handleTrendCommand = async (options: TrendCommandOptions) => {
  const { core, model, from, to } = options;

  let res: Array<ConsumptionAggregate> = [];

  if (model) {
    res =
      (await core.repo?.consumption.getAggregateInBetweenByModel(
        from.getTime(),
        to.getTime(),
      )) || [];
  } else {
    res =
      (await core.repo?.consumption.getAggregateInBetween(
        from.getTime(),
        to.getTime(),
      )) || [];
  }

  console.log(res);
};
