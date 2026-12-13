#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
NS_ASSUME_NONNULL_BEGIN
/// Synthesizes one touch path. points: flat [x0,y0,t0, x1,y1,t1, ...] in screen points / seconds; lifts at liftAt.
BOOL MSynthesizeTouch(NSArray<NSNumber *> *points, double liftAt, NSError **error);
NS_ASSUME_NONNULL_END
NS_ASSUME_NONNULL_BEGIN
BOOL MSynthesizeMulti(NSArray<NSArray<NSNumber *> *> *paths, double liftAt, NSError **error);
NS_ASSUME_NONNULL_END
